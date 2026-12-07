import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, lstat, rename, unlink, writeFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { audioGraph, audioInputs, audioSourceVersion, splitAudioSource } from './audioSource'
import { getFfmpegPath } from './export'
import { previewInfo } from './previewAudio'
import { decodeSpectrogram, encodeSpectrogram, spectralFrequency, SPECTRAL_BINS, SPECTRAL_COLUMNS,
  SPECTRAL_MAX_HZ, SPECTRAL_MIN_HZ, SPECTRAL_DYNAMIC_RANGE_DB, type Spectrogram } from '../shared/spectral'

export const SPECTRAL_CACHE_LIMIT = 100 * 1024 * 1024
const FFT_BINS = 1024
let active: { controller: AbortController; interrupted: boolean } | undefined
let pauses = 0
let resumed = Promise.resolve()
let resume: (() => void) | undefined

export function suspendSpectralWork(): () => void {
  if (pauses++ === 0) {
    resumed = new Promise<void>(resolve => { resume = resolve })
    if (active) { active.interrupted = true; active.controller.abort() }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--pauses === 0) { resume?.(); resume = undefined }
  }
}

async function waitForResume(signal: AbortSignal): Promise<void> {
  while (pauses) {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const abort = (): void => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      void resumed.then(resolve).finally(() => signal.removeEventListener('abort', abort))
    })
  }
  signal.throwIfAborted()
}

// Native streaming FFT columns, not showspectrumpic (which retains the whole audio).
// Combine spectral magnitudes, never PCM samples, so opposite-phase channels survive.
export class SpectralAccumulator {
  private carry = Buffer.alloc(0)
  private blocks: Uint8Array[] = []
  private current = new Uint8Array(SPECTRAL_BINS)
  private blockSize = 1
  private inBlock = 0
  private frames = 0
  private ranges: [number, number][]
  constructor(private channels: number, maxHz: number) {
    if (!Number.isInteger(channels) || channels < 1 || channels > 32 || !Number.isFinite(maxHz) || maxHz <= SPECTRAL_MIN_HZ || maxHz > SPECTRAL_MAX_HZ)
      throw new Error('Invalid spectral audio format')
    this.ranges = Array.from({ length: SPECTRAL_BINS }, (_, row) => {
      const position = 1 - row / (SPECTRAL_BINS - 1)
      const low = spectralFrequency(position - 0.5 / (SPECTRAL_BINS - 1), maxHz)
      const high = spectralFrequency(position + 0.5 / (SPECTRAL_BINS - 1), maxHz)
      const at = (hz: number): number => (hz - SPECTRAL_MIN_HZ) / (maxHz - SPECTRAL_MIN_HZ) * (FFT_BINS - 1)
      return [Math.max(0, Math.floor(at(low))), Math.min(FFT_BINS - 1, Math.ceil(at(high)))]
    })
  }
  push(chunk: Buffer): void {
    const bytes = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk
    const plane = this.channels * FFT_BINS, frameSize = plane * 3
    let offset = 0
    for (; offset + frameSize <= bytes.length; offset += frameSize) {
      for (let row = 0; row < SPECTRAL_BINS; row++) {
        const [low, high] = this.ranges[row]
        let peak = this.current[row]
        for (let channel = 0; channel < this.channels; channel++)
          for (let bin = low; bin <= high; bin++)
            peak = Math.max(peak, bytes[offset + channel * FFT_BINS + FFT_BINS - 1 - bin])
        this.current[row] = peak
      }
      this.frames++
      if (++this.inBlock === this.blockSize) {
        this.blocks.push(this.current)
        this.current = new Uint8Array(SPECTRAL_BINS); this.inBlock = 0
        if (this.blocks.length === SPECTRAL_COLUMNS * 2) {
          for (let i = 0; i < SPECTRAL_COLUMNS; i++) {
            const left = this.blocks[i * 2], right = this.blocks[i * 2 + 1]
            for (let row = 0; row < SPECTRAL_BINS; row++) left[row] = Math.max(left[row], right[row])
            this.blocks[i] = left
          }
          this.blocks.length = SPECTRAL_COLUMNS; this.blockSize *= 2
        }
      }
    }
    this.carry = Buffer.from(bytes.subarray(offset))
  }
  finish(): { width: number; magnitudes: Uint8Array } {
    if (this.carry.length) throw new Error('Incomplete spectral frame')
    if (!this.frames) throw new Error('No spectral frames decoded')
    const width = Math.min(SPECTRAL_COLUMNS, this.frames)
    const magnitudes = new Uint8Array(width * SPECTRAL_BINS)
    const blocks = this.inBlock ? [...this.blocks, this.current] : this.blocks
    for (let block = 0; block < blocks.length; block++) {
      const first = Math.floor(block * this.blockSize * width / this.frames)
      const last = Math.min(width, Math.ceil(Math.min(this.frames, (block + 1) * this.blockSize) * width / this.frames))
      for (let x = first; x < last; x++)
        for (let row = 0; row < SPECTRAL_BINS; row++) {
          const index = row * width + x
          magnitudes[index] = Math.max(magnitudes[index], blocks[block][row])
        }
    }
    return { width, magnitudes }
  }
}

async function decode(path: string, start: number, seconds: number | null, channels: number, maxHz: number, signal: AbortSignal): Promise<ReturnType<SpectralAccumulator['finish']>> {
  const bin = getFfmpegPath()
  if (!bin) throw new Error('FFmpeg is unavailable')
  const group = await splitAudioSource(path)
  signal.throwIfAborted()
  const graph = audioGraph(group)
  const filters = [seconds === null ? '' : `atrim=duration=${seconds}`, 'asetpts=N/SR/TB', 'aresample=48000'].filter(Boolean)
  const spectrum = `showspectrum=s=1x${FFT_BINS}:mode=combined:color=channel:saturation=0:slide=replace:scale=log:fscale=lin:start=${SPECTRAL_MIN_HZ}:stop=${maxHz}:legend=0:overlap=0:win_func=hann:drange=${SPECTRAL_DYNAMIC_RANGE_DB}`
  // Mono FFT branches also avoid separate-mode FFT buffer indexing bugs in FFmpeg 6.1.
  const branches = Array.from({ length: channels }, (_, channel) => `[channel${channel}]`)
  let filter = `${graph.prefix}${group ? graph.input : '[0:a:0]'}${filters.join(',')},`
  if (channels === 1) filter += spectrum + '[spectral]'
  else {
    filter += `asplit=${channels}${branches.join('')};`
    filter += branches.map((label, channel) => `${label}pan=mono|c0=c${channel},${spectrum}[spectrum${channel}]`).join(';')
    filter += ';' + branches.map((_, channel) => `[spectrum${channel}]`).join('') + `vstack=inputs=${channels}[spectral]`
  }
  const args = ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
    ...audioInputs(path, group, start), '-filter_complex_threads', '1', '-filter_complex',
    filter, '-map', '[spectral]',
    '-an', '-sn', '-dn', '-map_metadata', '-1', '-fps_mode', 'passthrough',
    '-c:v', 'rawvideo', '-threads:v', '1', '-pix_fmt', 'yuv444p', '-f', 'rawvideo', 'pipe:1']
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true })
    const accumulator = new SpectralAccumulator(channels, maxHz)
    let failure: Error | undefined, stderr = ''
    const abort = (): void => { child.kill() }
    const timer = setTimeout(() => { failure = new Error('Spectral analysis stalled'); child.kill() }, 30000)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.on('error', error => { failure = error })
    child.stdout.on('data', (bytes: Buffer) => {
      if (failure || signal.aborted) return
      timer.refresh()
      try { accumulator.push(bytes) }
      catch (error) { failure = error as Error; child.kill() }
    })
    child.stderr.on('data', (bytes: Buffer) => { stderr = (stderr + bytes.toString()).slice(-16384) })
    child.on('close', (code, stopSignal) => {
      clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (signal.aborted) return reject(signal.reason)
      if (failure || code !== 0) return reject(failure ?? new Error(stderr.trim() || `Spectral decoder exited (${code ?? stopSignal})`))
      try { resolve(accumulator.finish()) } catch (error) { reject(error) }
    })
  })
}

export async function trimSpectralCache(limit = SPECTRAL_CACHE_LIMIT): Promise<void> {
  const folder = join(app.getPath('userData'), 'cache', 'spectral')
  const names = await readdir(folder).catch(() => [])
  const files = await Promise.all(names.filter(name => /^[a-f0-9]{64}\.bin$/.test(name)).map(async name => {
    const path = join(folder, name), info = await lstat(path).catch(() => undefined)
    // Account for allocated blocks too: tiny visualizations still occupy a disk cluster.
    return info?.isFile() ? { path, bytes: Math.max(info.size, (info.blocks ?? 0) * 512,
      Math.ceil(info.size / 4096) * 4096), time: info.mtimeMs } : undefined
  }))
  const entries = files.filter(file => file !== undefined).sort((a, b) => a.time - b.time)
  let total = entries.reduce((sum, file) => sum + file.bytes, 0)
  for (const file of entries) {
    if (total <= limit) break
    try { await unlink(file.path); total -= file.bytes }
    catch { /* A locked cache file must not be counted as reclaimed space. */ }
  }
}

export async function getSpectrogram(path: string, start = 0, seconds: number | null = null, signal: AbortSignal = new AbortController().signal): Promise<Spectrogram> {
  if (!Number.isFinite(start) || start < 0 || start > Number.MAX_SAFE_INTEGER / 48000 ||
      (seconds !== null && (!Number.isFinite(seconds) || seconds <= 0 || seconds > Number.MAX_SAFE_INTEGER / 48000)) ||
      (seconds === null && start !== 0)) throw new Error('Invalid spectral bounds')
  active?.controller.abort()
  const job = { controller: new AbortController(), interrupted: false }
  active = job
  const abort = (): void => job.controller.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    for (;;) {
      await waitForResume(signal)
      if (pauses) continue
      if (active !== job) throw new DOMException('Spectral request superseded', 'AbortError')
      job.controller = new AbortController(); job.interrupted = false
      if (signal.aborted) abort()
      const work = job.controller.signal
      try {
        const info = await previewInfo(path, work)
        const maxHz = Math.min(SPECTRAL_MAX_HZ, Math.floor(info.sampleRate / 2))
        const key = createHash('sha256').update(JSON.stringify(['spectral-v1', path, info.version, start, seconds])).digest('hex')
        const folder = join(app.getPath('userData'), 'cache', 'spectral'), file = join(folder, key + '.bin')
        let cached: Spectrogram | undefined
        try {
          const size = await lstat(file)
          if (size.isFile() && size.size <= 36 + SPECTRAL_COLUMNS * SPECTRAL_BINS) cached = decodeSpectrogram(await readFile(file))
        } catch { /* A missing/corrupt visualization cache is regenerated. */ }
        if (cached && cached.start === start && cached.seconds === seconds && cached.sourceChannels === info.channels && cached.maxHz === maxHz) {
          work.throwIfAborted()
          if (info.version !== await audioSourceVersion(path)) throw new Error('Audio changed during spectral analysis')
          void utimes(file, new Date(), new Date()).catch(() => {})
          return cached
        }
        const output = await decode(path, start, seconds, info.channels, maxHz, work)
        work.throwIfAborted()
        if (info.version !== await audioSourceVersion(path)) throw new Error('Audio changed during spectral analysis')
        const data: Spectrogram = { ...output, height: SPECTRAL_BINS, minHz: SPECTRAL_MIN_HZ, maxHz, sourceChannels: info.channels, start, seconds }
        const temporary = file + '.' + randomUUID() + '.tmp'
        try {
          await mkdir(folder, { recursive: true })
          await writeFile(temporary, encodeSpectrogram(data)); work.throwIfAborted()
          await rename(temporary, file)
          await trimSpectralCache()
        } catch { /* Cache availability never blocks the visualization. */ }
        finally { await unlink(temporary).catch(() => {}) }
        work.throwIfAborted()
        return data
      } catch (error) {
        if (job.interrupted && !signal.aborted) continue
        throw error
      }
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (active === job) active = undefined
  }
}

export async function serveSpectrogram(path: string, query: URLSearchParams, requestHeaders: Headers, origin: string, signal: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
  if (requestHeaders.get('origin') === origin) { headers['Access-Control-Allow-Origin'] = origin; headers.Vary = 'Origin' }
  const start = query.has('start') ? Number(query.get('start')) : 0
  const seconds = query.has('seconds') ? Number(query.get('seconds')) : null
  try {
    const data = await getSpectrogram(path, start, seconds, signal)
    return new Response(encodeSpectrogram(data), { headers: { ...headers, 'Content-Type': 'application/octet-stream' } })
  } catch (error) {
    return new Response(signal.aborted ? 'Spectral analysis cancelled' : error instanceof Error ? error.message : 'Spectral analysis failed',
      { status: signal.aborted ? 499 : 400, headers })
  }
}
