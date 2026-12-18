import { validateSyncPoint, syncPointOutputOffset } from '../shared/syncPoint'
import {
  audioGraph,
  audioInputs,
  audioMapping,
  readSourceIdentity,
  assertSourceIdentity,
  splitAudioSource
} from './audioSource'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  link,
  lstat,
  mkdtemp,
  open,
  realpath,
  rm,
  stat,
  unlink
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import {
  assertMediaIdentity,
  assertImportedWaveIdentity,
  readMediaIdentity
} from '../../ptsl-local/media-identity.cjs'
import {
  SESSION_BIT_DEPTHS,
  SESSION_SAMPLE_RATES,
  type ProToolsTransfer,
  type ProToolsTransferRequest
} from '../shared/proTools'
import { getFfmpegPath } from './export'
import { mediaFilename } from '../shared/mediaNaming'
import { readMediaNameFields } from './mediaNaming'
import { monoFilters, validateSumToMono } from '../shared/mono'
import { validateClipGainDb } from '../shared/clipGain'
import {
  validateVarispeed,
  validatePreservePitch,
  processingSampleRate,
  varispeedFilters,
  varispeedSuffix
} from '../shared/varispeed'
import type { ProToolsWork } from './proToolsOperation'
import { renderProToolsAudio } from './proToolsRender'
import { renderTimeStretch } from './timeStretchRender'
import { isVerb, tailFrames } from '../shared/verb'
import { TIME_STRETCH_ENGINE } from '../shared/timeStretch'
import {
  ProToolsTransferRegistry,
  transferRegistryFolder,
  type TransferMetadata
} from './proToolsTransferRegistry'

const run = promisify(execFile)
const codecs = { 16: 'pcm_s16le', 24: 'pcm_s24le', 32: 'pcm_f32le' } as const
const ffmpegOptions = { encoding: 'buffer', maxBuffer: 256 * 1024 } as const
// Keep only verified fingerprints/paths, never audio buffers or trusted disk manifests.
const preparedMedia = new Map<string, Pick<ProToolsTransfer, 'files' | 'outputFrames'>>()
const preparations = new Map<string, Promise<ProToolsTransfer>>()

function identityWork(
  work: ProToolsWork,
  message: string,
  phase: 'source' | 'verify' | 'publish' = 'verify'
): Pick<ProToolsWork, 'signal'> & { onProgress: (completed: number, total: number) => void } {
  return {
    signal: work.signal,
    onProgress: (completed: number, total: number) =>
      work.report?.({ phase, message, completed, total, unit: 'bytes' })
  }
}

function channelSuffix(channels: number, index: number): string {
  return channels === 2 ? (index === 0 ? '.L' : '.R') : `_CH${String(index + 1).padStart(2, '0')}`
}

interface WaveFormat {
  channels: number
  sampleRate: number
  channelMask: number
  blockAlign: number
  bitDepth: number
  format: number
}

function waveHeader(
  buffer: Buffer
): WaveFormat & { dataOffset?: number; dataBytes?: number; timeReference?: bigint } {
  const riff = buffer.toString('ascii', 0, 4)
  if ((riff !== 'RIFF' && riff !== 'RF64') || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('FFmpeg did not produce a WAV header')
  }
  let format: WaveFormat | undefined
  let rf64Data: number | undefined
  let timeReference: bigint | undefined
  for (let pos = 12; pos + 8 <= buffer.length;) {
    const id = buffer.toString('ascii', pos, pos + 4)
    const bytes = buffer.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'data' && format) {
      return {
        ...format,
        timeReference,
        dataOffset: body,
        dataBytes: riff === 'RF64' && bytes === 0xffffffff ? rf64Data : bytes
      }
    }
    if (body + bytes > buffer.length) break
    if (id === 'ds64' && bytes >= 28) rf64Data = Number(buffer.readBigUInt64LE(body + 8))
    if (id === 'bext' && bytes >= 346) timeReference = buffer.readBigUInt64LE(body + 338)
    if (id === 'fmt ' && bytes >= 16) {
      const tag = buffer.readUInt16LE(body)
      const extensible = tag === 0xfffe && bytes >= 40 && buffer.readUInt16LE(body + 16) >= 22 &&
        buffer.subarray(body + 26, body + 40).equals(Buffer.from('000000001000800000aa00389b71', 'hex'))
      const channels = buffer.readUInt16LE(body + 2)
      format = {
        channels,
        sampleRate: buffer.readUInt32LE(body + 4),
        blockAlign: buffer.readUInt16LE(body + 12),
        bitDepth: buffer.readUInt16LE(body + 14),
        format: extensible ? buffer.readUInt16LE(body + 24) : tag,
        channelMask: extensible
          ? buffer.readUInt32LE(body + 20)
          : channels === 1
            ? 4
            : channels === 2
              ? 3
              : 0
      }
    }
    pos = body + bytes + (bytes % 2)
  }
  if (!format) throw new Error('Missing WAV audio format')
  return format
}

async function verifyOutput(
  path: string,
  profile: ProToolsTransferRequest['profile'],
  channels: number,
  timeReference?: number,
  sync = true
): Promise<{ frames: number; mask: number; size: number }> {
  // These generated outputs need a writable handle for fsync on Windows.
  const file = await open(path, sync ? 'r+' : 'r')
  try {
    const size = (await file.stat()).size
    const bytes = Buffer.alloc(Math.min(16384, size))
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    const wave = waveHeader(bytes.subarray(0, bytesRead))
    const { dataOffset, dataBytes, blockAlign } = wave
    if (
      !dataOffset ||
      !dataBytes ||
      !blockAlign ||
      dataOffset + dataBytes > size ||
      dataBytes % blockAlign ||
      wave.sampleRate !== profile.sampleRate ||
      wave.bitDepth !== profile.bitDepth ||
      wave.channels !== channels ||
      blockAlign !== (channels * profile.bitDepth) / 8 ||
      wave.format !== (profile.bitDepth === 32 ? 3 : 1)
    ) {
      throw new Error(
        'The rendered WAV did not match the session profile or contained no complete audio frames'
      )
    }
    if (timeReference !== undefined && wave.timeReference !== BigInt(timeReference)) {
      throw new Error('The rendered BWF timestamp did not match the requested placement')
    }
    if (sync) await file.sync()
    return { frames: dataBytes / blockAlign, mask: wave.channelMask, size }
  } finally {
    await file.close()
  }
}

export function validateProToolsTransfer(request: ProToolsTransferRequest): void {
  if (!request || typeof request.sourcePath !== 'string' || !isAbsolute(request.sourcePath)) {
    throw new Error('Choose a catalog audio file')
  }
  if (request.preserveHandles !== undefined && typeof request.preserveHandles !== 'boolean') {
    throw new Error('Choose whether to preserve the source handles.')
  }
  if (request.asciiFilenames !== undefined && typeof request.asciiFilenames !== 'boolean')
    throw new Error('Choose whether to simplify Pro Tools filenames.')
  if (request.syncPoint !== undefined) validateSyncPoint(request.syncPoint)
  if (request.verb !== undefined && !isVerb(request.verb)) throw new Error('Invalid VERB preset.')
  if (request.phat !== undefined && typeof request.phat !== 'boolean') throw new Error('Invalid PHAT option.')
  validateSumToMono(request.sumToMono)
  validateVarispeed(request.varispeed)
  validatePreservePitch(request.preservePitch)
  validateClipGainDb(request.clipGainDb)
  if (request.padLfe !== undefined && typeof request.padLfe !== 'boolean')
    throw new Error('Invalid 5.0 to 5.1 adaptation.')
  const { profile, region, spot } = request
  if (
    !profile ||
    !SESSION_SAMPLE_RATES.some((rate) => rate === profile.sampleRate) ||
    !SESSION_BIT_DEPTHS.includes(profile.bitDepth) ||
    (profile.channels !== 'interleaved' && profile.channels !== 'split-mono')
  ) {
    throw new Error('Choose a supported Pro Tools session audio profile')
  }
  if (request.padLfe && (request.sumToMono || profile.channels !== 'interleaved'))
    throw new Error('5.0 to 5.1 adaptation requires an interleaved destination without Sum to Mono.')
  if (
    region !== null &&
    (!region ||
      !Number.isFinite(region.start) ||
      !Number.isFinite(region.end) ||
      region.start < 0 ||
      region.end <= region.start)
  ) {
    throw new Error('The region needs an end after its nonnegative start')
  }
  if (
    spot !== undefined &&
    (!spot ||
      !Number.isSafeInteger(spot.timeReference) ||
      spot.timeReference < 0 ||
      spot.timeReference >= 86400 * profile.sampleRate ||
      typeof spot.track !== 'string' ||
      spot.track.length > 120)
  ) {
    throw new Error('Use an integer BWF reference within one day at the selected sample rate')
  }
}

// Fresh preparation already verified and published these exact outputs; checking layout does not reread them.
export function validateTransferTarget(transfer: ProToolsTransfer, targetChannels: number): void {
  if (
    !transfer.files.length ||
    transfer.files.some((file) => file.channels !== targetChannels) ||
    (transfer.files.length > 1 && targetChannels !== 1)
  ) {
    throw new Error('The WAV channel layout does not match the selected Pro Tools track.')
  }
}

async function verifySessionMedia(
  file: ProToolsTransfer['files'][number],
  transfer: ProToolsTransfer,
  work: ProToolsWork,
  sync: boolean
): Promise<void> {
  if (!(await lstat(file.path)).isFile()) throw new Error('Session media is not a regular file.')
  const verified = await verifyOutput(
    file.path,
    transfer.profile,
    file.channels,
    transfer.spot?.timeReference,
    sync
  )
  const mask = verified.mask || (file.channels < 3 ? (file.channels === 1 ? 4 : 3) : 0)
  if (verified.frames !== transfer.outputFrames || mask !== file.channelMask)
    throw new Error('The published session WAV is incomplete or has a different channel layout.')
  const identity = await (sync ? assertMediaIdentity : assertImportedWaveIdentity)(
    file.path,
    file,
    identityWork(work, 'Checking session media identity…', 'publish')
  )
  file.bytes = identity.bytes
  file.sha256 = identity.sha256
}

async function publishSessionMedia(
  staged: string,
  file: ProToolsTransfer['files'][number],
  transfer: ProToolsTransfer,
  work: ProToolsWork,
  published: string[]
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    work.signal?.throwIfAborted()
    let created = false
    const message = 'Saving session media…'
    work.report?.({ phase: 'publish', message, completed: 0, total: file.bytes, unit: 'bytes' })
    try {
      try {
        // Exclusive, same-volume hard links avoid copying large full-length WAVs.
        await link(staged, file.path)
        published.push(file.path)
        created = true
      } catch (error) {
        if (
          !['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EINVAL'].includes(
            (error as NodeJS.ErrnoException).code ?? ''
          )
        )
          throw error
        const output = createWriteStream(file.path, { flags: 'wx' })
        output.once('open', () => {
          published.push(file.path)
          created = true
        })
        const input = createReadStream(staged)
        let completed = 0
        input.on('data', (chunk) => {
          completed += chunk.length
          work.report?.({ phase: 'publish', message, completed, total: file.bytes, unit: 'bytes' })
        })
        await pipeline(input, output, { signal: work.signal })
      }
    } catch (error) {
      if (created || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    try {
      await verifySessionMedia(file, transfer, work, created)
      return
    } catch (error) {
      if (created || work.signal?.aborted) throw error
      // An occupied but different/unverifiable file is never overwritten or referenced.
      const name = basename(file.path).replace(
        /_[a-f0-9]{12}(?=(?:\.[LR]|_CH\d{2})?\.wav$)/i,
        '_' + randomUUID().replaceAll('-', '').slice(0, 12)
      )
      file.path = join(dirname(file.path), name)
    }
  }
  throw new Error('Could not reserve a verified session media filename.')
}

async function publishTransfer(
  stage: string,
  transfer: ProToolsTransfer,
  metadata: TransferMetadata,
  work: ProToolsWork,
  reuse: boolean
): Promise<ProToolsTransfer> {
  const stagedFiles = reuse ? [] : transfer.files.map((file) => join(stage, basename(file.path)))
  const published: string[] = []
  const registry = await ProToolsTransferRegistry.open(transfer.folder)
  try {
    registry.begin()
    if (!reuse) {
      const names = registry.candidateNames(
        metadata.mediaKey,
        transfer.files.length > 1 ? 'split-mono' : 'interleaved',
        transfer.files.map(file => basename(file.path))
      )
      // Disk records provide names only. publishSessionMedia verifies each candidate
      // against this fresh render, including PCM identity after PT metadata changes.
      if (names) transfer.files.forEach((file, index) => {
        file.path = join(dirname(file.path), names[index])
      })
    }
    for (const [index, file] of transfer.files.entries()) {
      work.signal?.throwIfAborted()
      if (reuse) {
        work.report?.({
          phase: 'publish',
          message: `Checking reusable session media ${index + 1}/${transfer.files.length}…`
        })
        try {
          await verifySessionMedia(file, transfer, work, false)
        } catch (cause) {
          if (work.signal?.aborted) throw cause
          throw Object.assign(
            new Error('Previously prepared media could not be verified.', { cause }),
            { code: 'CACHED_MEDIA_UNVERIFIED' }
          )
        }
      } else await publishSessionMedia(stagedFiles[index], file, transfer, work, published)
    }
    work.signal?.throwIfAborted()
    for (const staged of stagedFiles) await unlink(staged)
    await rm(stage, { recursive: true })
    work.signal?.throwIfAborted()
    // The registry transaction is the commit marker; Spot receives files only after commit.
    registry.record(transfer, metadata)
    registry.commit()
    return transfer
  } catch (error) {
    const cleanup = await Promise.allSettled(published.map((path) => unlink(path)))
    const failures = cleanup.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    if (failures.length)
      throw new AggregateError(
        [error, ...failures.map((result) => result.reason)],
        'Session media publication failed; some uncommitted files could not be removed.'
      )
    throw error
  } finally {
    try { registry.rollback() } finally { registry.close() }
  }
}

async function prepareTransfer(
  request: ProToolsTransferRequest,
  destination: string,
  expectedSourceIdentity?: ProToolsTransfer['sourceIdentity'],
  work: ProToolsWork = {}
): Promise<ProToolsTransfer> {
  work.signal?.throwIfAborted()
  validateProToolsTransfer(request)
  // A selected region must decay into silence rather than the subsequent source audio.
  if (request.verb && request.region) request = { ...request, preserveHandles: false }
  const bin = getFfmpegPath()
  if (!bin) throw new Error('FFmpeg is unavailable')
  const { sourcePath, profile, region, spot } = request
  const source = await stat(sourcePath, { bigint: true })
  if (!source.isFile()) throw new Error('The source is not an audio file')
  const sourceIdentity = expectedSourceIdentity
    ? await assertSourceIdentity(
        sourcePath,
        expectedSourceIdentity,
        identityWork(work, 'Checking source identity…', 'source')
      )
    : await readSourceIdentity(
        sourcePath,
        identityWork(work, 'Checking source identity…', 'source')
      )
  const nameFields = await readMediaNameFields(sourcePath, request.naming)
  work.signal?.throwIfAborted()
  const sourceGroup = await splitAudioSource(sourcePath)
  const input = [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-xerror',
    ...audioInputs(sourcePath, sourceGroup)
  ]
  let originalWave: ReturnType<typeof waveHeader> | undefined
  const inputFile = await open(sourcePath, 'r')
  try {
    const header = Buffer.alloc(16384)
    const { bytesRead } = await inputFile.read(header, 0, header.length, 0)
    try {
      originalWave = waveHeader(header.subarray(0, bytesRead))
    } catch {
      /* Other formats use the decoder. */
    }
  } finally {
    await inputFile.close()
  }
  const sourceFrames =
    originalWave &&
    ((originalWave.format === 1 && [8, 16, 24, 32].includes(originalWave.bitDepth)) ||
      (originalWave.format === 3 && [32, 64].includes(originalWave.bitDepth))) &&
    originalWave.sampleRate > 0 && originalWave.channels > 0 && originalWave.channels <= 32 &&
    originalWave.blockAlign === (originalWave.channels * originalWave.bitDepth) / 8 &&
    originalWave.dataBytes !== undefined && originalWave.dataBytes > 0 &&
    originalWave.dataOffset !== undefined &&
    Number.isSafeInteger(originalWave.dataBytes) &&
    originalWave.dataOffset + originalWave.dataBytes <= Number(source.size) &&
    originalWave.dataBytes % originalWave.blockAlign === 0
      ? originalWave.dataBytes / originalWave.blockAlign
      : undefined
  // A zero-duration WAV lets the same decoder report the rate, channels and
  // layout used by the render without relying on cached catalog metadata.
  // Complete PCM/float headers already provide that information. Avoid starting
  // FFmpeg at all on a repeated verified WAV; retain the decoder for other inputs.
  work.report?.({ phase: 'verify', message: 'Reading the audio format…' })
  let info: Pick<WaveFormat, 'channels' | 'sampleRate' | 'channelMask'> | undefined = sourceGroup
    ? { channels: sourceGroup.channels, sampleRate: sourceGroup.sampleRate,
        channelMask: sourceGroup.channels === 6 ? 63 : 3 }
    : sourceFrames !== undefined ? originalWave : undefined
  if (!info) {
    const { stdout } = await run(
      bin,
      [...input, ...audioMapping(sourceGroup), '-t', '0', '-c:a', 'pcm_s24le', '-f', 'wav', 'pipe:1'],
      { ...ffmpegOptions, signal: work.signal }
    )
    info = waveHeader(stdout)
  }
  if (!info.sampleRate || !info.channels || info.channels > 32)
    throw new Error('Unsupported input channel count or rate')
  if (request.expectedChannels !== undefined && request.expectedChannels !== info.channels)
    throw new Error('The source channel layout changed. Reindex the library before sending it.')
  const padLfe = request.padLfe === true && info.channels === 5
  if (request.padLfe && info.channels !== 5 && info.channels !== 6)
    throw new Error('5.0 to 5.1 adaptation requires a five-channel source.')
  if (padLfe && (info.channels !== 5 || ![0x37, 0x607].includes(info.channelMask)))
    throw new Error('5.0 to 5.1 requires an identified L/R/C/Ls/Rs source layout; the source layout is missing or different.')
  const startSample = Math.round((region?.start ?? 0) * info.sampleRate)
  const endSample = region ? Math.round(region.end * info.sampleRate) : null
  if (
    !Number.isSafeInteger(startSample) ||
    (endSample !== null && (!Number.isSafeInteger(endSample) || endSample <= startSample))
  ) {
    throw new Error('The region must contain at least one source sample')
  }

  const filters: string[] = []
  if (endSample !== null && !request.preserveHandles)
    filters.push(`atrim=start_sample=${startSample}:end_sample=${endSample}`)
  filters.push('asetpts=N/SR/TB')
  const mono = validateSumToMono(request.sumToMono)
  const outputChannels = mono ? 1 : padLfe ? 6 : info.channels
  if (mono) filters.push(...monoFilters(info.channels))
  if (padLfe) filters.push('pan=5.1|FL=c0|FR=c1|FC=c2|LFE=0*c0|BL=c3|BR=c4')
  const rate = validateVarispeed(request.varispeed)
  const preservePitch = validatePreservePitch(request.preservePitch)
  const effectiveRate = processingSampleRate(rate, info.sampleRate, preservePitch)
  const syncOffset = request.syncPoint ? syncPointOutputOffset(request.syncPoint, info.sampleRate, startSample,
    endSample ?? sourceGroup?.frames ?? sourceFrames ?? Number.MAX_SAFE_INTEGER,
    profile.sampleRate, rate, !!request.preserveHandles, preservePitch) : undefined
  const stretch = preservePitch && rate !== 1
  const processed = stretch || !!request.phat || !!request.verb
  if (!preservePitch) filters.push(...varispeedFilters(rate, info.sampleRate, profile.sampleRate))
  if ((preservePitch || rate === 1) && profile.sampleRate !== info.sampleRate)
    filters.push(`aresample=${profile.sampleRate}`)
  const clipGainDb = validateClipGainDb(request.clipGainDb)
  const postFilters: string[] = []
  if (clipGainDb !== 0) (request.phat || request.verb ? postFilters : filters).push(`volume=${clipGainDb}dB:precision=double`)
  const split = profile.channels === 'split-mono' && outputChannels > 1
  const copyAudio =
    !request.verb &&
    !request.phat &&
    !sourceGroup &&
    sourceFrames !== undefined &&
    !split &&
    !mono &&
    !padLfe &&
    clipGainDb === 0 &&
    rate === 1 &&
    (endSample === null || request.preserveHandles) &&
    originalWave?.sampleRate === profile.sampleRate &&
    originalWave.channels === info.channels &&
    originalWave.bitDepth === profile.bitDepth &&
    originalWave.format === (profile.bitDepth === 32 ? 3 : 1)
  const channels = split ? 1 : outputChannels
  // Placement and editable region bounds do not change full-handle media bytes.
  // Name the processed sound in canonical interleaved form: .wav and .L/.R (or
  // _CHnn) share its UID, while each physical representation is cached separately.
  const mediaKey = createHash('sha256')
    .update(
      JSON.stringify({
        version: 'protools-media-v1',
        sourceIdentity,
        sampleRate: profile.sampleRate,
        bitDepth: profile.bitDepth,
        channels: outputChannels,
        split: false,
        mono,
        playbackRate: effectiveRate,
        ...(request.verb ? { verb: request.verb, verbVersion: request.verb === 'med' ? 3 : 2 } : {}),
        ...(request.phat ? { phat: 'phat-v1' } : {}),
        ...(stretch ? { preservePitch: true, stretchEngine: TIME_STRETCH_ENGINE } : {}),
        trim: endSample !== null && !request.preserveHandles ? [startSample, endSample] : null,
        timeReference: spot?.timeReference ?? null,
        // Omit unity gain to retain the exact UIDs of existing unprocessed media.
        ...(clipGainDb === 0 ? {} : { clipGainDb }),
        ...(padLfe ? { padLfe: true } : {})
      })
    )
    .digest('hex')
  const names = Array.from({ length: split ? outputChannels : 1 }, (_, index) =>
    mediaFilename(
      nameFields,
      mediaKey.slice(0, 12),
      'wav',
      varispeedSuffix(rate, preservePitch) + (mono ? '__mono' : '') + (request.phat ? '__phat' : '') + (request.verb ? '__verb-' + request.verb : ''),
      split ? channelSuffix(outputChannels, index) : '',
      request.asciiFilenames === true
    )
  )
  const cacheKey = JSON.stringify([await realpath(destination), mediaKey, split, names])
  const cached = preparedMedia.get(cacheKey)
  const id = randomUUID()
  const folder = await transferRegistryFolder(destination)
  const stage = await mkdtemp(join(folder, 'transfer-'))
  try {
    let outputFrames: number | undefined = cached?.outputFrames
    const files: ProToolsTransfer['files'] = cached ? cached.files.map((file) => ({ ...file })) : []
    if (!cached) {
      const outputMask = mono ? 4 : padLfe ? 63 : info.channelMask
      const rawInput = ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'f32le', '-ar', String(profile.sampleRate), '-ac', String(outputChannels),
        ...(outputMask ? ['-channel_layout', '0x' + outputMask.toString(16)] : ['-guess_layout_max', '0']), '-i', 'pipe:0']
      const args = [...(processed ? rawInput : input), '-n']
      const renderGroup = processed ? undefined : sourceGroup
      const graph = audioGraph(renderGroup)
      const renderFilters = processed ? postFilters : filters
      if (split) {
        const branches = names.map((_, index) => `[s${index}]`)
        const maps = branches.map((branch, index) => `${branch}pan=mono|c0=c${index}[out${index}]`)
        args.push(
          '-filter_complex',
          `${graph.prefix}${renderGroup ? graph.input : '[0:a:0]'}${renderFilters.length ? renderFilters.join(',') + ',' : ''}asplit=${outputChannels}${branches.join('')};${maps.join(';')}`
        )
      }
      if (!split && renderGroup)
        args.push('-filter_complex', graph.prefix + `${graph.input}${renderFilters.join(',')}[whole]`)
      for (const [index, name] of names.entries()) {
        args.push('-map', split ? `[out${index}]` : renderGroup ? '[whole]' : '0:a:0')
        if (!split && !copyAudio && !renderGroup && renderFilters.length) args.push('-af', renderFilters.join(','))
        args.push(
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-c:a',
          copyAudio ? 'copy' : codecs[profile.bitDepth],
          '-rf64',
          'auto'
        )
        if (spot) args.push('-write_bext', '1', '-metadata', `time_reference=${spot.timeReference}`)
        args.push(join(stage, name))
      }
      const renderedFrames =
        endSample !== null && !request.preserveHandles ? endSample - startSample : sourceGroup?.frames ?? sourceFrames
      const totalSeconds =
        renderedFrames === undefined
          ? undefined
          : renderedFrames / effectiveRate
      if (processed) {
        await renderTimeStretch({ ffmpeg: bin, decodeArgs: [...input, ...audioMapping(sourceGroup, filters),
          '-vn', '-sn', '-dn', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'], encodeArgs: args,
          sampleRate: profile.sampleRate, channels: outputChannels, rate: stretch ? rate : 1, phat: request.phat, verb: request.verb,
          expectedInputFrames: !stretch || renderedFrames === undefined ? undefined : renderedFrames * profile.sampleRate / info.sampleRate,
          outputFrames: !stretch || totalSeconds === undefined ? undefined : Math.round(totalSeconds * profile.sampleRate)
        }, work)
      } else await renderProToolsAudio(bin, args, work, totalSeconds)
      for (const [index, name] of names.entries()) {
        work.signal?.throwIfAborted()
        work.report?.({
          phase: 'verify',
          message: `Finalizing output ${index + 1}/${names.length}…`
        })
        const output = await verifyOutput(join(stage, name), profile, channels, spot?.timeReference)
        if (outputFrames !== undefined && outputFrames !== output.frames)
          throw new Error('Split channels have unequal lengths')
        const outputMask = output.mask || (channels < 3 ? (channels === 1 ? 4 : 3) : 0)
        const expectedMask = padLfe ? 63 : info.channelMask
        if (!mono && !split && expectedMask && outputMask !== expectedMask) {
          throw new Error('The WAV encoder changed the source channel layout. Choose split mono.')
        }
        if (endSample !== null && !request.preserveHandles) {
          const expected =
            ((endSample - startSample) * profile.sampleRate) /
            effectiveRate + (request.verb ? tailFrames(request.verb, profile.sampleRate) : 0)
          if (
            Math.abs(output.frames - expected) >
            (preservePitch ? Math.max(1, Math.ceil(profile.sampleRate / effectiveRate)) : profile.sampleRate === effectiveRate ? 0 : 1)
          ) {
            throw new Error(
              'The rendered region was shorter or longer than requested. Check the source bounds.'
            )
          }
        }
        outputFrames = output.frames
        if (copyAudio && sourceFrames !== undefined && output.frames !== sourceFrames)
          throw new Error('The copied media has a different sample count.')
        const identity = await readMediaIdentity(
          join(stage, name),
          identityWork(work, `Checking output ${index + 1}/${names.length}…`)
        )
        files.push({
          path: join(destination, name),
          channels,
          channelMask: outputMask,
          ...identity
        })
      }
    }
    const unchanged = await stat(sourcePath, { bigint: true })
    if (
      source.dev !== unchanged.dev ||
      source.ino !== unchanged.ino ||
      source.size !== unchanged.size ||
      source.mtimeNs !== unchanged.mtimeNs ||
      source.ctimeNs !== unchanged.ctimeNs
    )
      throw new Error('The source changed or was disconnected during preparation')
    await assertSourceIdentity(
      sourcePath,
      sourceIdentity,
      identityWork(work, 'Verifying the source stayed unchanged…')
    )
    let clipRegion: ProToolsTransfer['clipRegion']
    if (request.preserveHandles) {
      const scale = profile.sampleRate / effectiveRate
      const startFrame = Math.round(startSample * scale)
      const requestedEnd = endSample === null ? outputFrames! : Math.round(endSample * scale)
      const endFrame = Math.min(requestedEnd, outputFrames!)
      const tolerance = preservePitch ? Math.max(1, Math.ceil(profile.sampleRate / effectiveRate)) : profile.sampleRate === effectiveRate ? 0 : 1
      if (
        !Number.isSafeInteger(startFrame) ||
        !Number.isSafeInteger(requestedEnd) ||
        startFrame < 0 ||
        endFrame <= startFrame ||
        requestedEnd > outputFrames! + tolerance
      ) {
        throw new Error(
          'The source region is outside the available media or contains no output sample.'
        )
      }
      clipRegion = { startFrame, endFrame }
    }
    const transfer: ProToolsTransfer = {
      id,
      folder,
      files,
      sourceSampleRate: info.sampleRate,
      sourceChannels: info.channels,
      sourceChannelMask: info.channelMask,
      sourceIdentity,
      startSample,
      endSample,
      outputFrames: outputFrames!,
      clipRegion,
      profile,
      spot
    }
    // Retain the trusted clean render, even when Pro Tools later appends or edits its own metadata.
    const renderedIdentities = files.map((file) => ({ bytes: file.bytes, sha256: file.sha256 }))
    const visibleFrames = (clipRegion?.endFrame ?? outputFrames!) - (clipRegion?.startFrame ?? 0)
    if (syncOffset !== undefined && syncOffset > visibleFrames)
      throw new Error('The saved Sync Point exceeds the available prepared audio.')
    const published = await publishTransfer(
      stage,
      transfer,
      {
        varispeed: rate,
        ...(preservePitch ? { preservePitch: true } : {}),
        sumToMono: mono,
        ...(request.verb ? { verb: request.verb } : {}),
        ...(request.phat ? { phat: true } : {}),
        ...(clipGainDb === 0 ? {} : { clipGainDb }),
        ...(padLfe ? { padLfe: true } : {}),
        source: basename(sourcePath),
        preserveHandles: !!request.preserveHandles,
        renderMode: copyAudio ? 'copy' : 'convert',
        ...(request.origin ? { origin: request.origin } : {}),
        mediaKey,
        renderedIdentities
      },
      work,
      !!cached
    )
    preparedMedia.delete(cacheKey)
    preparedMedia.set(cacheKey, {
      files: published.files.map((file, index) => ({ ...file, ...renderedIdentities[index] })),
      outputFrames: published.outputFrames
    })
    if (preparedMedia.size > 32) preparedMedia.delete(preparedMedia.keys().next().value!)
    return syncOffset === undefined ? published : { ...published, syncOffsetFrames: syncOffset }
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    if (
      cached &&
      !work.signal?.aborted &&
      (error as NodeJS.ErrnoException).code === 'CACHED_MEDIA_UNVERIFIED'
    ) {
      preparedMedia.delete(cacheKey)
      return prepareTransfer(request, destination, sourceIdentity, work)
    }
    throw error
  }
}

export async function prepareProToolsTransfer(
  request: ProToolsTransferRequest,
  destination: string,
  expectedSourceIdentity?: ProToolsTransfer['sourceIdentity'],
  work: ProToolsWork = {}
): Promise<ProToolsTransfer> {
  // A shared file becomes reusable only after its owner has committed the registry record.
  // Serialize by canonical session folder so rollback cannot remove another send's media.
  work.signal?.throwIfAborted()
  const key = await realpath(destination)
  const previous = preparations.get(key)
  const task = (previous ?? Promise.resolve())
    .catch(() => {})
    .then(() => prepareTransfer(request, destination, expectedSourceIdentity, work))
  preparations.set(key, task)
  try {
    return await task
  } finally {
    if (preparations.get(key) === task) preparations.delete(key)
  }
}
