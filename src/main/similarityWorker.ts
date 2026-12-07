import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { audioInputs, audioMapping, audioSourceVersion, splitAudioSource } from './audioSource'
import { getSoundByPath } from './db'
import type { OpenCatalog } from './catalogs'
import { catalogOnline } from './indexer'
import { SimilarityRanking } from './similarityRanking'
import { similarityCachePath } from './similarityCache'
import { loadClapTextEncoder } from './clapTextEncoder'
import { clapTextQuery } from '../shared/clapText'
import { SimilarityResults } from './similarityResults'
import { countCatalogScanSounds, extendCatalogScan } from './catalogScan'
import { currentSimilarityCandidates, normalizeSignature, openSimilarityIndex, readSignature, saveSignature,
  signatureCount, similarityWindows, strongestChannel, beginSimilarityScan, readSimilarityScan,
  saveSimilarityScan, advanceSimilarityScan, similarityScanPage, type Signature } from './similarityCore'
import { SIMILARITY_SAMPLE_RATE, SIMILARITY_WINDOW_SECONDS,
  type SimilarityStatus, type SimilaritySearch, type SimilarityReferenceStatus, type SimilarityPageRequest } from '../shared/similarity'

if (!process.send || !process.connected) throw new Error('The similarity runtime requires a local IPC parent.')
const config = JSON.parse(process.argv[2]) as { catalog: string; index: string; model: string; ffmpeg: string; source?: OpenCatalog['source']; priority?: number }
let catalog: DatabaseSync, index: DatabaseSync
let active: AbortController | undefined
let status: SimilarityStatus = { phase: 'idle', modelReady: true, indexed: 0, done: 0, total: 0, reused: 0, failed: 0, message: 'Ready to scan the library.' }
let priority = config.priority ?? 0
let resumePriority: (() => void) | undefined
let activePhase: 'analyze' | 'search' = 'analyze'
let encoder: Promise<{ encode: (samples: Float32Array) => Promise<Float32Array> }> | undefined
let textEncoder: ReturnType<typeof loadClapTextEncoder> | undefined
let ranking: SimilarityRanking | undefined
let textResults: SimilarityResults | undefined
let opening: Promise<void> | undefined
let closing = false
const requests = new Set<Promise<void>>()

function send(message: object): void {
  if (process.connected) process.send!(message, error => {
    if (error && !closing) void close().catch(error => { console.error(error); process.exitCode = 1 })
  })
}

function databases(): Promise<void> {
  if (!opening) opening = (async () => {
  send({ loading: 'Opening the saved similarity database…' })
  await mkdir(dirname(config.index), { recursive: true })
  index = openSimilarityIndex(config.index)
  send({ loading: 'Opening the Local library catalog…' })
  catalog = new DatabaseSync(config.catalog, { readOnly: true })
  catalog.exec('PRAGMA busy_timeout=3000; PRAGMA cache_size=-8192')
  send({ loading: 'Counting saved audio signatures…' })
  status.indexed = signatureCount(index)
  const scan = readSimilarityScan(index)
  if (scan) status = { ...status, ...scan, scan, phase: 'idle', message: scan.complete ? 'Previous library scan complete.' : 'Saved scan ready to resume.' }
  })()
  return opening
}
function report(patch: Partial<SimilarityStatus>): void {
  status = { ...status, ...patch }; send({ progress: status })
}

function catalogVersion(): number {
  return (catalog.prepare('PRAGMA data_version').get() as { data_version: number }).data_version
}

function refreshedStatus(): SimilarityStatus {
  send({ loading: 'Reading the saved scan position…' })
  const previous = readSimilarityScan(index)
  const scan = previous && extendCatalogScan(catalog, previous)
  if (!active && scan && scan !== previous) saveSimilarityScan(index, scan)
  send({ loading: 'Refreshing signature and available-sound totals…' })
  status = { ...status, indexed: signatureCount(index), libraryTotal: countCatalogScanSounds(catalog),
    ...(scan ? { ...scan, scan } : {}),
    ...(!active && scan && scan !== previous && !scan.complete
      ? { message: 'Library changes included. Resume scan continues from the saved position; existing signatures are retained.' } : {}) }
  return status
}

async function waitForPriority(signal: AbortSignal): Promise<void> {
  while (priority > 0) {
    signal.throwIfAborted()
    report({ phase: 'paused', message: `Paused for foreground audio or Pro Tools; ${activePhase === 'search' ? 'search' : 'scan'} will resume automatically.` })
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => { signal.removeEventListener('abort', abort); resumePriority = undefined }
      const abort = (): void => { cleanup(); reject(signal.reason) }
      resumePriority = (): void => { cleanup(); resolve() }
      signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort()
    })
  }
  signal.throwIfAborted()
  if (status.phase === 'paused') report({ phase: activePhase, message: activePhase === 'search' ? 'Resuming similarity search…' : 'Resuming similarity analysis…' })
}

async function model(): Promise<Awaited<NonNullable<typeof encoder>>> {
  if (!encoder) encoder = (async () => {
    const [{ ClapFeatureExtractor }, runtime] = await Promise.all([import('@xenova/transformers'), import('onnxruntime-node')])
    const ort = runtime.default ?? runtime
    const extractor = new ClapFeatureExtractor(JSON.parse(await readFile(join(config.model, 'preprocessor_config.json'), 'utf8')))
    const session = await ort.InferenceSession.create(join(config.model, 'onnx/audio_model_quantized.onnx'),
      { intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['cpu'] })
    return { encode: async (samples: Float32Array): Promise<Float32Array> => {
      const inputs = await extractor(samples)
      const feeds = Object.fromEntries(session.inputNames.map(name => {
        const input = inputs[name]
        return [name, new ort.Tensor(input.type, input.data, input.dims)]
      }))
      const result = await session.run(feeds)
      return normalizeSignature(result.audio_embeds.data as Float32Array)
    } }
  })().catch(error => { encoder = undefined; throw error })
  return encoder
}

async function excerpt(path: string, channels: number, start: number, signal: AbortSignal): Promise<Float32Array> {
  const split = await splitAudioSource(path)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-filter_threads', '1', '-filter_complex_threads', '1',
      ...audioInputs(path, split, start), ...audioMapping(split, [
        `aresample=${SIMILARITY_SAMPLE_RATE}`, `atrim=end_sample=${SIMILARITY_SAMPLE_RATE * SIMILARITY_WINDOW_SECONDS}`
      ]), '-threads', '1', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1']
    const child = spawn(config.ffmpeg, args, { windowsHide: true })
    const parts: Buffer[] = []; let bytes = 0, stderr = '', failure: Error | undefined
    const abort = (): void => { child.kill() }
    const timer = setTimeout(() => { failure = new Error('Similarity audio decoding stalled.'); child.kill() }, 30000)
    signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort()
    child.stdout.on('data', (part: Buffer) => {
      timer.refresh(); bytes += part.length
      if (bytes > (SIMILARITY_WINDOW_SECONDS + 1) * SIMILARITY_SAMPLE_RATE * channels * 4) {
        failure = new Error('Decoded similarity excerpt exceeds its limit.'); child.kill()
      } else parts.push(part)
    })
    child.stderr.on('data', (part: Buffer) => { stderr = (stderr + part.toString()).slice(-2000) })
    child.on('error', error => { failure = error })
    child.on('close', code => {
      clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else if (failure || code !== 0) reject(failure ?? new Error(stderr || 'Similarity audio decoding failed.'))
      else {
        try { resolve(strongestChannel(Buffer.concat(parts), channels).subarray(0, SIMILARITY_SAMPLE_RATE * SIMILARITY_WINDOW_SECONDS)) } catch (error) { reject(error) }
      }
    })
  })
}

function row(id: number): { id: number; path: string; duration: number; channels: number } {
  const found = catalog.prepare(`SELECT id,path,duration,channels FROM sounds s WHERE id=? AND coalesce(missing,0)=0
    AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path=s.path)`).get(id) as
    { id: number; path: string; duration: number; channels: number } | undefined
  if (!found || !Number.isInteger(found.channels) || found.channels < 1 || found.channels > 32)
    throw new Error('This sound is missing or has no supported audio format. Reindex the library if needed.')
  return found
}

async function signature(id: number, signal: AbortSignal): Promise<{ value: Signature; reused: boolean; added: boolean }> {
  const sound = row(id), stamp = await audioSourceVersion(sound.path)
  signal.throwIfAborted()
  const previous = readSignature(index, id)
  if (previous?.path === sound.path && previous.stamp === stamp) return { value: previous, reused: true, added: false }
  const vectors: Float32Array[] = [], hash = createHash('sha256').update(String(sound.duration))
  const engine = await model()
  for (const start of similarityWindows(sound.duration)) {
    await waitForPriority(signal)
    signal.throwIfAborted()
    const samples = await excerpt(sound.path, sound.channels, start, signal)
    if (!samples.some(value => value !== 0)) continue
    hash.update(String(start)); hash.update(Buffer.from(samples.buffer))
    const vector = await engine.encode(samples)
    signal.throwIfAborted(); vectors.push(vector)
  }
  if (!vectors.length) throw new Error('No audible samples were found in the analyzed excerpts.')
  const average = new Float32Array(vectors[0].length)
  for (const vector of vectors) for (let i = 0; i < average.length; i++) average[i] += vector[i] / vectors.length
  if (await audioSourceVersion(sound.path) !== stamp) throw new Error('Audio changed during similarity analysis. Retry this sound.')
  signal.throwIfAborted()
  const value = { id, path: sound.path, stamp, fingerprint: hash.digest('hex'), vector: normalizeSignature(average) }
  saveSignature(index, value)
  // A disposable RAM cache must not turn a successfully saved signature into an analysis failure.
  try { ranking?.update(value) } catch { ranking = undefined }
  return { value, reused: false, added: !previous }
}

async function sourceOnline(): Promise<boolean> {
  return config.source ? catalogOnline(config.source) : true
}

async function reference(id: number): Promise<{ status: SimilarityReferenceStatus; value?: Signature }> {
  try {
    const sound = row(id), saved = readSignature(index, id)
    if (!saved) return { status: { available: false, message: 'This clip has not been analyzed yet. Run or resume the library scan in Settings → Similarity Engine.' } }
    if (!await sourceOnline()) return { status: { available: false, message: 'Reconnect the Local library before using this clip.' } }
    if (saved.path !== sound.path || saved.stamp !== await audioSourceVersion(sound.path))
      return { status: { available: false, message: 'This clip has changed since its analysis. Rescan the library in Settings → Similarity Engine.' } }
    return { status: { available: true, message: 'Find sounds similar to the selected clip across the analyzed Local library' }, value: saved }
  } catch { return { status: { available: false, message: 'The source audio or its analysis could not be checked. Reconnect the library and rescan if needed.' } } }
}

async function handleRequest({ id, kind, request }: { id: number; kind: string; request?: number | string | SimilarityPageRequest }): Promise<void> {
  let stopped = false
  let createdResults: SimilarityResults | undefined
  try {
    await databases()
    if (closing) throw new Error('The local library changed.')
    if (kind === 'status') { send({ id, value: refreshedStatus() }); return }
    if (kind === 'reference-status') { send({ id, value: (await reference(request as number)).status }); return }
    if (kind === 'text-page') {
      try {
        const results = textResults
        if (!results) throw new Error('This CLAP search expired. Run the description again.')
        const page = await results.page(request)
        if (textResults !== results || closing) throw new Error('This CLAP search expired. Run the description again.')
        send({ id, value: page })
      } catch (error) { send({ id, error: error instanceof Error ? error.message : String(error) }) }
      return
    }
    if (active) throw new Error('Stop the current similarity operation first.')
    const controller = new AbortController(); active = controller
    try {
      if (kind === 'scan') {
        activePhase = 'analyze'
        if (!await sourceOnline()) throw new Error('The library is offline. Reconnect it before resuming the scan.')
        controller.signal.throwIfAborted()
        let revision = catalogVersion()
        const previous = readSimilarityScan(index), expanded = previous && extendCatalogScan(catalog, previous)
        if (expanded && expanded !== previous) saveSimilarityScan(index, expanded)
        let scan = beginSimilarityScan(index, catalog), paused = false
        status.libraryTotal = countCatalogScanSounds(catalog)
        const refreshScope = (): void => {
          const current = catalogVersion()
          if (current === revision) return
          const expanded = extendCatalogScan(catalog, scan)
          if (expanded !== scan) { scan = expanded; saveSimilarityScan(index, scan) }
          status.libraryTotal = countCatalogScanSounds(catalog)
          revision = current
        }
        refreshScope()
        try { ranking?.reserve(Math.max(status.indexed, scan.total)) } catch { ranking = undefined }
        report({ phase: 'analyze', ...scan, scan, message: scan.done ? 'Resuming from the saved position…' : 'Preparing full library scan…' })
        await waitForPriority(controller.signal)
        await model()
        scanning: while (!controller.signal.aborted) {
          await waitForPriority(controller.signal)
          refreshScope()
          const ids = similarityScanPage(catalog, scan)
          if (!ids.length) {
            scan = { ...scan, complete: true, total: scan.done }; saveSimilarityScan(index, scan); break
          }
          if (!await sourceOnline()) { paused = true; break }
          for (const soundId of ids) {
            if (controller.signal.aborted) break scanning
            await waitForPriority(controller.signal)
            refreshScope()
            let reused = false, failure: string | undefined
            try {
              report({ phase: 'analyze', message: `Analyzing ${row(soundId).path.split(/[\\/]/).pop()}…` })
              const result = await signature(soundId, controller.signal)
              reused = result.reused; if (result.added) status.indexed++
            } catch (error) {
              if (controller.signal.aborted) break scanning
              if (!await sourceOnline()) { paused = true; break scanning }
              failure = error instanceof Error ? error.message : 'Audio analysis failed.'
            }
            refreshScope()
            scan = advanceSimilarityScan(index, scan, soundId, reused, failure)
            report({ ...scan, scan })
          }
        }
        refreshScope()
        report({ phase: 'idle', ...scan, scan, message: scan.complete
          ? `Library scan complete. ${scan.reused} reused; ${scan.failed} failed.`
          : paused ? 'Library disconnected. Reconnect and resume from the saved position.'
          : 'Scan paused. Resume continues after the last completed file, including after restart.' })
        send({ id, value: status })
      } else if (kind === 'search' || kind === 'search-text') {
        activePhase = 'search'
        if (!signatureCount(index)) throw new Error('Scan some library sounds in Settings → Similarity Engine first.')
        let query: Pick<Signature, 'vector'> & Partial<Pick<Signature, 'id' | 'fingerprint'>>
        if (kind === 'search-text') {
          const text = clapTextQuery(request)
          if (!await sourceOnline()) throw new Error('The library is offline. Reconnect it before searching.')
          report({ phase: 'search', message: 'Encoding the sound description with local CLAP…' })
          await waitForPriority(controller.signal)
          textEncoder ??= loadClapTextEncoder(config.model).catch(error => { textEncoder = undefined; throw error })
          const encode = await textEncoder
          await waitForPriority(controller.signal)
          query = { vector: await encode(text, controller.signal) }
        } else {
          report({ phase: 'search', message: 'Checking the reference signature…' })
          const seed = await reference(request as number)
          if (!seed.status.available || !seed.value) throw new Error(seed.status.message)
          query = seed.value
        }
        controller.signal.throwIfAborted()
        ranking ??= new SimilarityRanking(index, similarityCachePath(config.index))
        const candidatePath = currentSimilarityCandidates(catalog, index, config.source?.identity.split(':', 1)[0])
        report({ message: 'Comparing saved similarity signatures…' })
        const loadProgress = (done: number, total: number, phase: import('./similarityRanking').SimilarityLoadPhase): void => report({ message: phase === 'load'
            ? `Loading prepared similarity index ${done.toLocaleString()}/${total.toLocaleString()}…`
            : phase === 'prepare'
              ? `Preparing fast similarity search ${done.toLocaleString()}/${total.toLocaleString()}… One-time preparation after signature changes; following launches reuse it.`
              : phase === 'save'
                ? `Saving prepared similarity index ${done.toLocaleString()}/${total.toLocaleString()}… Future launches can load it directly.`
                : 'Comparing saved similarity signatures…' })
        const cooperate = (): Promise<void> => waitForPriority(controller.signal)
        if (kind === 'search-text') {
          const scores = await ranking.score(query.vector, controller.signal, loadProgress, cooperate)
          textResults?.close()
          createdResults = new SimilarityResults(catalog, index, config.index, config.source?.identity.split(':', 1)[0])
          textResults = createdResults
          await createdResults.build(scores, controller.signal, cooperate,
            (done, total) => report({ message: `Preparing ranked results ${done.toLocaleString()}/${total.toLocaleString()}…` }))
          const value = await createdResults.page({ session: createdResults.session })
          controller.signal.throwIfAborted()
          report({ phase: 'idle', indexed: signatureCount(index), message: `${value.page.total.toLocaleString()} ranked CLAP results ready.${ranking.cacheWarning ? ` ${ranking.cacheWarning}` : ''}` })
          send({ id, value })
          return
        }
        const candidates = await ranking.rank(query, 100, controller.signal, loadProgress, cooperate, async id => !!await candidatePath(id))
        const matches: SimilaritySearch['matches'] = []
        for (const candidate of candidates) {
          const path = await candidatePath(candidate.id)
          const sound = path && getSoundByPath(catalog, path)
          if (sound && sound.id === candidate.id && !sound.missing) matches.push({ row: sound, score: candidate.score })
        }
        const value: SimilaritySearch = { matches }
        controller.signal.throwIfAborted()
        report({ phase: 'idle', indexed: signatureCount(index), message: `${matches.length} similar sounds found.${ranking.cacheWarning ? ` ${ranking.cacheWarning}` : ''}` })
        send({ id, value })
      } else throw new Error('Unknown similarity operation.')
    } finally { stopped = controller.signal.aborted; active = undefined }
  } catch (error) {
    if (createdResults) { createdResults.close(); if (textResults === createdResults) textResults = undefined }
    const scan = index && readSimilarityScan(index)
    report({ phase: 'idle', ...(scan ? { ...scan, scan } : {}), message: stopped
      ? 'Scan paused. Resume continues after the last completed file, including after restart.'
      : error instanceof Error ? error.message : String(error) })
    if (stopped && kind === 'scan') send({ id, value: status })
    else send({ id, error: status.message })
  }
}

async function close(): Promise<void> {
  closing = true
  active?.abort(new Error('The local library changed.'))
  // Includes model initialization, native inference, FFmpeg exit, outstanding
  // reference/status reads and any atomic search-cache publication/cleanup.
  await Promise.allSettled(requests)
  textResults?.close(); textResults = undefined
  encoder = undefined
  textEncoder = undefined
  ranking = undefined
  try { index?.close() }
  finally { try { catalog?.close() } finally { if (process.connected) process.disconnect() } }
}

process.on('disconnect', () => { if (!closing) void close().catch(error => { console.error(error); process.exitCode = 1 }) })
process.on('message', (input: unknown) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const message = input as { id: number; kind: string; request?: number | string | SimilarityPageRequest; priority?: number }
  if (closing) return
  if (message.kind === 'close') { void close().catch(error => { throw error }); return }
  if (message.kind === 'clear-text-results') { textResults?.close(); textResults = undefined; return }
  if (message.kind === 'priority') { priority = message.priority ?? 0; if (!priority) resumePriority?.(); return }
  if (message.kind === 'stop') {
    active?.abort(new Error('Similarity analysis stopped.'))
    report({ phase: active ? 'stopping' : 'idle', message: 'Pausing scan; completed work is saved.' })
    return
  }
  const task = handleRequest(message)
  requests.add(task)
  void task.then(() => requests.delete(task), error => {
    requests.delete(task)
    send({ id: message.id, error: error instanceof Error ? error.message : String(error) })
  })
})
