import { audioInputs, audioMapping, splitAudioSource, type SplitAudioSource } from './audioSource'
// Waveform overviews for the main preview, made in the main process so the
// renderer never has to download and decode a whole (possibly huge) file.
// ffmpeg streams raw samples at the native rate (exact peaks, low memory), and
// results are cached on disk so revisiting a sound is instant.
import { app } from 'electron'
import { type ChildProcess, spawn } from 'child_process'
import { createHash } from 'crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { getFfmpegPath } from './export'
import {
  MAX_WAVEFORM_CHANNELS,
  type WaveformPreparationOutcome,
  type WaveformPeaks,
  type WaveformResolution
} from '../shared/waveform'

export const PEAK_BUCKETS = 16000
export const OVERVIEW_BUCKETS = 1024
// Frames per fine block while streaming; blocks are merged into buckets at the end.
const MAX_BLOCKS = 65536
const CACHE_LIMIT_BYTES = 100 * 1024 * 1024
const CACHE_HEADER_BYTES = 24

// Collects per-block maxima from interleaved float32 chunks of any size.
export class PeakAccumulator {
  private blocks: number[][]
  private blockSize = 16
  private current: number[]
  private inBlock = 0
  private carry = Buffer.alloc(0)
  frames = 0

  constructor(private channels: number) {
    if (!Number.isInteger(channels) || channels < 1) throw new Error('Invalid audio channel count')
    const displayed = Math.min(channels, MAX_WAVEFORM_CHANNELS)
    this.blocks = Array.from({ length: displayed }, () => [])
    this.current = Array(displayed).fill(0)
  }

  push(chunk: Buffer): void {
    const buf = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk
    const ch = this.channels
    const usable = buf.length - (buf.length % (4 * ch))
    // Copy into an aligned buffer so samples can be read as a Float32Array.
    const bytes = new Uint8Array(usable)
    bytes.set(buf.subarray(0, usable))
    const samples = new Float32Array(bytes.buffer)
    for (let i = 0; i < samples.length; i += ch) {
      for (let c = 0; c < this.blocks.length; c++) {
        const v = Math.abs(samples[i + c])
        if (v > this.current[c]) this.current[c] = v
      }
      this.frames++
      if (++this.inBlock === this.blockSize) {
        for (let c = 0; c < this.blocks.length; c++) this.blocks[c].push(this.current[c])
        this.current.fill(0)
        this.inBlock = 0
        if (this.blocks[0].length === MAX_BLOCKS) {
          // Keep long recordings bounded while preserving the maxima already read.
          for (const channel of this.blocks) {
            for (let i = 0; i < MAX_BLOCKS / 2; i++)
              channel[i] = Math.max(channel[2 * i], channel[2 * i + 1])
            channel.length = MAX_BLOCKS / 2
          }
          this.blockSize *= 2
        }
      }
    }
    this.carry = Buffer.from(buf.subarray(usable))
  }

  finish(
    buckets = Math.min(PEAK_BUCKETS, Math.ceil(this.frames / this.blockSize))
  ): Float32Array[] {
    if (this.carry.length) throw new Error('Incomplete audio frame')
    const complete = this.blocks[0].length
    const n = complete + Number(this.inBlock > 0)
    return this.blocks.map((channel, c) => {
      const out = new Float32Array(buckets)
      if (n === 0) return out
      for (let b = 0; b < buckets; b++) {
        const s = Math.floor((b * n) / buckets)
        const e = Math.max(s + 1, Math.floor(((b + 1) * n) / buckets))
        let m = 0
        for (let i = s; i < e && i < n; i++)
          m = Math.max(m, i === complete ? this.current[c] : channel[i])
        out[b] = Math.min(1, m)
      }
      return out
    })
  }
}

// Read the encoder's WAV header before collecting samples, so channel counts
// come from the decoder instead of potentially incomplete catalog metadata.
export class WaveformPeakStream {
  private header = Buffer.alloc(0)
  private accumulator: PeakAccumulator | undefined
  sourceChannels = 0

  get frames(): number {
    return this.accumulator?.frames ?? 0
  }

  push(chunk: Buffer): void {
    if (this.accumulator) {
      this.accumulator.push(chunk)
      return
    }
    this.header = Buffer.concat([this.header, chunk])
    if (this.header.length < 12) return
    if (
      !['RIFF', 'RF64'].includes(this.header.toString('ascii', 0, 4)) ||
      this.header.toString('ascii', 8, 12) !== 'WAVE'
    ) {
      throw new Error('Invalid decoded WAV header')
    }
    for (let offset = 12; offset + 8 <= this.header.length;) {
      const id = this.header.toString('ascii', offset, offset + 4)
      const size = this.header.readUInt32LE(offset + 4)
      const body = offset + 8
      if (id === 'data') {
        if (!this.sourceChannels) throw new Error('Missing decoded channel format')
        this.accumulator = new PeakAccumulator(this.sourceChannels)
        this.accumulator.push(this.header.subarray(body))
        this.header = Buffer.alloc(0)
        return
      }
      if (body + size > 16384) throw new Error('Decoded WAV header exceeds its limit')
      if (body + size > this.header.length) return
      if (id === 'fmt ') {
        if (size < 16) throw new Error('Invalid decoded channel format')
        const channels = this.header.readUInt16LE(body + 2)
        const format = this.header.readUInt16LE(body)
        const sampleFormat =
          format === 0xfffe && size >= 40 ? this.header.readUInt16LE(body + 24) : format
        if (
          !channels ||
          sampleFormat !== 3 ||
          this.header.readUInt16LE(body + 14) !== 32 ||
          this.header.readUInt16LE(body + 12) !== channels * 4
        )
          throw new Error('Expected interleaved float32 audio')
        this.sourceChannels = channels
      }
      offset = body + size + (size % 2)
    }
  }

  finish(): Float32Array[] {
    if (!this.accumulator) throw new Error('Missing decoded audio data')
    return this.accumulator.finish()
  }
}

function cacheDir(): string {
  const dir = join(app.getPath('userData'), 'cache', 'peaks')
  mkdirSync(dir, { recursive: true })
  return dir
}

function cacheKey(path: string, group?: SplitAudioSource): string | null {
  try {
    if (group)
      return createHash('sha1')
        .update('split-v1:' + group.primary + ':' + group.version)
        .digest('hex')
    const st = statSync(path)
    // Keep overview filenames stable so legacy float payloads can be compacted in place.
    return createHash('sha1')
      .update(`v4\0${path}\0${st.mtimeMs}\0${st.size}\0${PEAK_BUCKETS}`)
      .digest('hex')
  } catch {
    return null
  }
}

// Capture before moving a source: the normal keys require its file stats.
export function duplicateWaveformKeys(paths: string[], group?: SplitAudioSource): string[] {
  return [...new Set([...paths.map(path => cacheKey(path)), ...(group ? [cacheKey(group.primary, group)] : [])]
    .filter((key): key is string => !!key))]
}

export function forgetDuplicateWaveforms(keys: string[]): void {
  for (const key of keys) {
    if (!/^[a-f0-9]{40}$/.test(key)) throw new Error('Invalid waveform cache identity.')
    if (detailCache?.key === key) detailCache = undefined
    for (const directory of [cacheDir(), preparedDir()]) {
      try { unlinkSync(join(directory, `${key}.bin`)) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
  }
}

// Sample rate of the first audio stream, from ffmpeg's input summary, e.g.
// "Stream #0:0: Audio: vorbis, 44100 Hz, stereo, fltp".
export function inputSampleRate(stderr: string): number | null {
  const m = /Stream #\d+:\d+[^\n]*: Audio: [^\n]*?(\d+) Hz/.exec(stderr)
  return m ? parseInt(m[1], 10) : null
}

// Preview requests can cancel each other. Catalog preparation has its own decoder.
type DecodedPeaks = { overview: WaveformPeaks; detail: WaveformPeaks }
type Decode = {
  path: string
  proc: ChildProcess
  done: Promise<DecodedPeaks>
  interrupted?: boolean
}
let active: Decode | null = null
let preparing: Decode | null = null
// Fine detail belongs only to the current preview; it never accumulates on disk.
let detailCache: { key: string; peaks: WaveformPeaks } | undefined
let waveformPauses = 0
let resumed = Promise.resolve()
let resumeWaveforms: (() => void) | undefined

// Give transfers disk priority; interrupted overview/detail jobs resume instead of counting as failures.
export function suspendWaveformWork(): () => void {
  if (waveformPauses++ === 0) {
    resumed = new Promise((resolve) => {
      resumeWaveforms = resolve
    })
    for (const job of [active, preparing]) {
      if (job) {
        job.interrupted = true
        job.proc.kill()
      }
    }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--waveformPauses === 0) {
      resumeWaveforms?.()
      resumeWaveforms = undefined
    }
  }
}

function preparedDir(): string {
  const dir = join(app.getPath('userData'), 'cache', 'prepared-peaks')
  mkdirSync(dir, { recursive: true })
  return dir
}

function overviewOf(peaks: WaveformPeaks): WaveformPeaks {
  const length = peaks.channels[0].length
  const buckets = Math.min(OVERVIEW_BUCKETS, length)
  return {
    ...peaks,
    channels: peaks.channels.map((channel) => {
      const output = new Float32Array(buckets)
      for (let bucket = 0; bucket < buckets; bucket++) {
        const from = Math.floor((bucket * length) / buckets)
        const to = Math.floor(((bucket + 1) * length) / buckets)
        for (let index = from; index < to; index++)
          output[bucket] = Math.max(output[bucket], channel[index])
      }
      return output
    })
  }
}

function encodeOverview(peaks: WaveformPeaks): Buffer {
  const buckets = peaks.channels[0].length
  const bytes = Buffer.alloc(CACHE_HEADER_BYTES + peaks.channels.length * buckets)
  bytes.write('WFP5', 0, 'ascii')
  bytes.writeUInt16LE(peaks.channels.length, 4)
  bytes.writeUInt16LE(peaks.sourceChannels, 6)
  bytes.writeUInt32LE(buckets, 8)
  let maximum = 0
  for (const channel of peaks.channels)
    for (const value of channel) maximum = Math.max(maximum, value)
  // A shared scale preserves very quiet sounds and relative channel levels.
  bytes.writeFloatLE(maximum, 12)
  bytes.writeDoubleLE(peaks.duration ?? -1, 16)
  if (maximum > 0)
    peaks.channels.forEach((channel, index) => {
      for (let bucket = 0; bucket < buckets; bucket++) {
        bytes[CACHE_HEADER_BYTES + index * buckets + bucket] = Math.round(
          (channel[bucket] / maximum) * 255
        )
      }
    })
  return bytes
}

function decodeOverview(raw: Buffer): WaveformPeaks | undefined {
  if (raw.length < CACHE_HEADER_BYTES || raw.toString('ascii', 0, 4) !== 'WFP5') return
  const count = raw.readUInt16LE(4)
  const sourceChannels = raw.readUInt16LE(6)
  const buckets = raw.readUInt32LE(8)
  const maximum = raw.readFloatLE(12)
  const duration = raw.readDoubleLE(16)
  if (
    !count ||
    count !== Math.min(sourceChannels, MAX_WAVEFORM_CHANNELS) ||
    buckets > OVERVIEW_BUCKETS ||
    raw.length !== CACHE_HEADER_BYTES + count * buckets ||
    !Number.isFinite(maximum) ||
    maximum < 0 ||
    maximum > 1 ||
    !Number.isFinite(duration) ||
    (duration < 0 && duration !== -1)
  )
    return
  if (maximum === 0 && raw.subarray(CACHE_HEADER_BYTES).some((value) => value !== 0)) return
  const channels = Array.from({ length: count }, (_, channel) =>
    Float32Array.from(
      raw.subarray(
        CACHE_HEADER_BYTES + channel * buckets,
        CACHE_HEADER_BYTES + (channel + 1) * buckets
      ),
      (value) => (value / 255) * maximum
    )
  )
  return { channels, sourceChannels, duration: duration >= 0 ? duration : null }
}

function readPeaks(file: string, key: string, persistent = false): WaveformPeaks | undefined {
  let raw: Buffer
  try {
    if (statSync(file).size > CACHE_HEADER_BYTES + MAX_WAVEFORM_CHANNELS * PEAK_BUCKETS * 4) return
    raw = readFileSync(file)
  } catch (error) {
    if (persistent && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return
  }
  const compact = decodeOverview(raw)
  if (compact) return compact
  if (raw.length < CACHE_HEADER_BYTES || raw.toString('ascii', 0, 4) !== 'WFP4') return
  const count = raw.readUInt16LE(4)
  const sourceChannels = raw.readUInt16LE(6)
  const buckets = raw.readUInt32LE(8)
  const duration = raw.readDoubleLE(16)
  if (
    !count ||
    count !== Math.min(sourceChannels, MAX_WAVEFORM_CHANNELS) ||
    buckets > PEAK_BUCKETS ||
    raw.length !== CACHE_HEADER_BYTES + count * buckets * 4 ||
    !Number.isFinite(duration) ||
    duration < -1
  )
    return
  const channels = Array.from({ length: count }, (_, channel) => {
    const start = raw.byteOffset + CACHE_HEADER_BYTES + channel * buckets * 4
    return new Float32Array(raw.buffer.slice(start, start + buckets * 4))
  })
  if (
    channels.some((channel) =>
      channel.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
    )
  )
    return
  const legacy = { channels, sourceChannels, duration: duration >= 0 ? duration : null }
  detailCache = { key, peaks: legacy }
  const bytes = encodeOverview(overviewOf(legacy))
  // Keep the legacy filename and replace its payload atomically, without rereading audio.
  try {
    publishPeaks(file, (staging) => writeFileSync(staging, bytes))
  } catch (error) {
    if (persistent) throw error
  }
  return decodeOverview(bytes)
}

export async function getWaveformPeaks(
  path: string,
  resolution: WaveformResolution = 'overview'
): Promise<WaveformPeaks> {
  if (resolution !== 'overview' && resolution !== 'detail')
    throw new Error('Invalid waveform resolution')
  const group = await splitAudioSource(path)
  const key = cacheKey(path, group)
  if (!key) throw new Error('File not found')
  if (detailCache?.key !== key) detailCache = undefined
  if (resolution === 'detail' && detailCache) return detailCache.peaks
  const file = join(cacheDir(), `${key}.bin`)
  if (resolution === 'overview') {
    const cached = readPeaks(join(preparedDir(), `${key}.bin`), key) ?? readPeaks(file, key)
    if (cached) return cached
  }
  if (waveformPauses) {
    await resumed
    return getWaveformPeaks(path, resolution)
  }
  if (active?.path === path) {
    const job = active
    try {
      return (await job.done)[resolution]
    } catch (error) {
      if (job.interrupted) return getWaveformPeaks(path, resolution)
      throw error
    }
  }
  if (preparing?.path === path) {
    try {
      const decoded = await preparing.done
      detailCache = { key, peaks: decoded.detail }
      return decoded[resolution]
    } catch {
      return getWaveformPeaks(path, resolution)
    }
  }
  active?.proc.kill()
  const pending = decodePeaks(path, resolution === 'overview' ? file : undefined, false, group)
  const job = active
  let decoded: DecodedPeaks
  try {
    decoded = await pending
  } catch (error) {
    if (job?.interrupted) return getWaveformPeaks(path, resolution)
    throw error
  }
  detailCache = { key, peaks: decoded.detail }
  return decoded[resolution]
}

export async function prepareWaveform(path: string, signal: AbortSignal): Promise<WaveformPreparationOutcome | undefined> {
  if ((active || waveformPauses) && !signal.aborted) {
    let stopWaiting!: () => void
    const stopped = new Promise<void>((resolve) => {
      stopWaiting = resolve
    })
    signal.addEventListener('abort', stopWaiting, { once: true })
    try {
      while ((active || waveformPauses) && !signal.aborted) {
        await Promise.race([
          waveformPauses ? resumed : active!.done.catch(() => undefined),
          stopped
        ])
      }
    } finally {
      signal.removeEventListener('abort', stopWaiting)
    }
  }
  if (signal.aborted) return
  const group = await splitAudioSource(path)
  if (signal.aborted) return
  const key = cacheKey(path, group)
  if (!key) throw new Error('File not found')
  const file = join(preparedDir(), `${key}.bin`)
  if (readPeaks(file, key, true)) return 'reused'
  const temporary = join(cacheDir(), `${key}.bin`)
  if (readPeaks(temporary, key)) {
    publishPeaks(file, (staging) => copyFileSync(temporary, staging))
    return 'reused'
  }
  const stop = (): void => { preparing?.proc.kill() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const pending = decodePeaks(path, file, true, group)
    const job = preparing
    try {
      await pending
      return 'generated'
    } catch (error) {
      if (job?.interrupted && !signal.aborted) return prepareWaveform(path, signal)
      throw error
    }
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

function publishPeaks(file: string, write: (staging: string) => void): void {
  const staging = file + '.tmp'
  try {
    write(staging)
    renameSync(staging, file)
  } finally {
    if (existsSync(staging)) unlinkSync(staging)
  }
}

function decodePeaks(
  path: string,
  file: string | undefined,
  persistent: boolean,
  group?: SplitAudioSource
): Promise<DecodedPeaks> {
  const bin = getFfmpegPath()
  if (!bin) return Promise.reject(new Error('ffmpeg binary not found'))
  // Preserve the decoder's channels; never mix them for display. The real sample
  // rate still comes from ffmpeg's stream info rather than a catalog header.
  const args = [
    '-hide_banner',
    '-nostats',
    '-v',
    'info',
    ...audioInputs(path, group),
    ...audioMapping(group),
    '-vn',
    '-map_metadata',
    '-1'
  ]
  args.push('-f', 'wav', '-acodec', 'pcm_f32le', 'pipe:1')

  const proc = spawn(bin, args)
  const stream = new WaveformPeakStream()
  let stderr = ''
  let failed = false
  const done = new Promise<DecodedPeaks>((resolve, reject) => {
    proc.stdout.on('data', (d: Buffer) => {
      if (failed) return
      try {
        stream.push(d)
      } catch (error) {
        failed = true
        proc.kill()
        reject(error)
      }
    })
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString()
    })
    proc.on('error', reject)
    proc.on('close', (code, signal) => {
      if (active?.proc === proc) active = null
      if (preparing?.proc === proc) preparing = null
      if (failed) return
      if (signal) return reject(new Error('cancelled'))
      if (code !== 0) {
        const lines = stderr.trim().split('\n')
        const msg = lines.filter((l) => /error|invalid|no such/i.test(l)).pop() ?? lines.pop()
        return reject(new Error(msg || `ffmpeg exited ${code}`))
      }
      let channels: Float32Array[]
      try {
        channels = stream.finish()
      } catch (error) {
        reject(error)
        return
      }
      const rate = inputSampleRate(stderr)
      const duration = rate ? stream.frames / rate : null
      const detail = { channels, sourceChannels: stream.sourceChannels, duration }
      const bytes = encodeOverview(overviewOf(detail))
      try {
        if (file) publishPeaks(file, (staging) => writeFileSync(staging, bytes))
      } catch (error) {
        if (persistent) return reject(error)
      }
      resolve({ overview: decodeOverview(bytes)!, detail })
    })
  })
  if (persistent) preparing = { path, proc, done }
  else active = { path, proc, done }
  return done
}

// Oldest-first trim, run at startup.
export function trimPeaksCache(limit = CACHE_LIMIT_BYTES): void {
  const dir = cacheDir()
  const entries = readdirSync(dir).map((n) => {
    const p = join(dir, n)
    const st = statSync(p)
    return { p, size: st.size, t: st.atimeMs || st.mtimeMs }
  })
  entries.sort((a, b) => a.t - b.t)
  let total = entries.reduce((n, e) => n + e.size, 0)
  for (const e of entries) {
    if (total <= limit) break
    try {
      unlinkSync(e.p)
      total -= e.size
    } catch {
      // ignore
    }
  }
}
