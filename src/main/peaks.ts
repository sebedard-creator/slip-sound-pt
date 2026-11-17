// Waveform overviews for the main preview, made in the main process so the
// renderer never has to download and decode a whole (possibly huge) file.
// ffmpeg streams raw samples at the native rate (exact peaks, low memory), and
// results are cached on disk so revisiting a sound is instant.
import { app } from 'electron'
import { type ChildProcess, spawn } from 'child_process'
import { createHash } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getFfmpegPath } from './export'

export const PEAK_BUCKETS = 16000
// Frames per fine block while streaming; blocks are merged into buckets at the end.
const MAX_BLOCKS = 65536
const CACHE_LIMIT_BYTES = 100 * 1024 * 1024

export interface WaveformPeaks {
  // Max absolute amplitude (0..1) per bucket, across all channels.
  peaks: Float32Array
  // Seconds, when the sample rate is known.
  duration: number | null
}

// Collects per-block maxima from interleaved float32 chunks of any size.
export class PeakAccumulator {
  private blocks: number[] = []
  private blockSize = 16
  private current = 0
  private inBlock = 0
  private carry = Buffer.alloc(0)
  frames = 0

  constructor(private channels: number) {}

  push(chunk: Buffer): void {
    const buf = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk
    const ch = this.channels
    const usable = buf.length - (buf.length % (4 * ch))
    // Copy into an aligned buffer so samples can be read as a Float32Array.
    const bytes = new Uint8Array(usable)
    bytes.set(buf.subarray(0, usable))
    const samples = new Float32Array(bytes.buffer)
    for (let i = 0; i < samples.length; i += ch) {
      for (let c = 0; c < ch; c++) {
        const v = Math.abs(samples[i + c])
        if (v > this.current) this.current = v
      }
      this.frames++
      if (++this.inBlock === this.blockSize) {
        this.blocks.push(this.current)
        this.current = 0
        this.inBlock = 0
        if (this.blocks.length === MAX_BLOCKS) {
          // Keep long recordings bounded while preserving the maxima already read.
          for (let i = 0; i < MAX_BLOCKS / 2; i++) {
            this.blocks[i] = Math.max(this.blocks[2 * i], this.blocks[2 * i + 1])
          }
          this.blocks.length = MAX_BLOCKS / 2
          this.blockSize *= 2
        }
      }
    }
    this.carry = Buffer.from(buf.subarray(usable))
  }

  finish(buckets = Math.min(PEAK_BUCKETS, Math.ceil(this.frames / this.blockSize))): Float32Array {
    if (this.inBlock > 0) this.blocks.push(this.current)
    const out = new Float32Array(buckets)
    const n = this.blocks.length
    if (n === 0) return out
    for (let b = 0; b < buckets; b++) {
      const s = Math.floor((b * n) / buckets)
      const e = Math.max(s + 1, Math.floor(((b + 1) * n) / buckets))
      let m = 0
      for (let i = s; i < e && i < n; i++) if (this.blocks[i] > m) m = this.blocks[i]
      out[b] = Math.min(1, m)
    }
    return out
  }
}

function cacheDir(): string {
  const dir = join(app.getPath('userData'), 'cache', 'peaks')
  mkdirSync(dir, { recursive: true })
  return dir
}

function cacheKey(path: string): string | null {
  try {
    const st = statSync(path)
    return createHash('sha1')
      .update(`v3\0${path}\0${st.mtimeMs}\0${st.size}\0${PEAK_BUCKETS}`)
      .digest('hex')
  } catch {
    return null
  }
}

// Sample rate of the first audio stream, from ffmpeg's input summary, e.g.
// "Stream #0:0: Audio: vorbis, 44100 Hz, stereo, fltp".
export function inputSampleRate(stderr: string): number | null {
  const m = /Stream #\d+:\d+[^\n]*: Audio: [^\n]*?(\d+) Hz/.exec(stderr)
  return m ? parseInt(m[1], 10) : null
}

// Preview requests can cancel each other. Catalog preparation has its own decoder.
type Decode = { path: string; proc: ChildProcess; done: Promise<WaveformPeaks> }
let active: Decode | null = null
let preparing: Decode | null = null

function preparedDir(): string {
  const dir = join(app.getPath('userData'), 'cache', 'prepared-peaks')
  mkdirSync(dir, { recursive: true })
  return dir
}

function readPeaks(file: string): WaveformPeaks | undefined {
  try {
    const raw = readFileSync(file)
    if (raw.length <= 8 || (raw.length - 8) % 4 !== 0) return
    const duration = raw.readDoubleLE(0)
    const peaks = new Float32Array(raw.buffer.slice(raw.byteOffset + 8, raw.byteOffset + raw.length))
    return { peaks, duration: duration >= 0 ? duration : null }
  } catch {
    return
  }
}

export async function getWaveformPeaks(path: string): Promise<WaveformPeaks> {
  const key = cacheKey(path)
  if (!key) throw new Error('File not found')
  const file = join(cacheDir(), `${key}.bin`)
  const cached = readPeaks(join(preparedDir(), `${key}.bin`)) ?? readPeaks(file)
  if (cached) return cached
  if (active?.path === path) return active.done
  if (preparing?.path === path) {
    try {
      return await preparing.done
    } catch {
      return getWaveformPeaks(path)
    }
  }
  active?.proc.kill()
  return decodePeaks(path, file, false)
}

export async function prepareWaveform(path: string, signal: AbortSignal): Promise<void> {
  if (active && !signal.aborted) {
    let stopWaiting!: () => void
    const stopped = new Promise<void>(resolve => { stopWaiting = resolve })
    signal.addEventListener('abort', stopWaiting, { once: true })
    try {
      while (active && !signal.aborted) {
        await Promise.race([active.done.catch(() => undefined), stopped])
      }
    } finally {
      signal.removeEventListener('abort', stopWaiting)
    }
  }
  if (signal.aborted) return
  const key = cacheKey(path)
  if (!key) throw new Error('File not found')
  const file = join(preparedDir(), `${key}.bin`)
  if (existsSync(file)) return
  const temporary = join(cacheDir(), `${key}.bin`)
  if (readPeaks(temporary)) {
    publishPeaks(file, staging => copyFileSync(temporary, staging))
    return
  }
  const stop = () => preparing?.proc.kill()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await decodePeaks(path, file, true)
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

function decodePeaks(path: string, file: string, persistent: boolean): Promise<WaveformPeaks> {
  const bin = getFfmpegPath()
  if (!bin) return Promise.reject(new Error('ffmpeg binary not found'))
  // Always two channels, so the frame layout never depends on header parsing
  // (mono is duplicated, surround is downmixed). The real sample rate comes from
  // ffmpeg's stream info rather than our header reader, which some files fool.
  const args = ['-hide_banner', '-v', 'info', '-i', path, '-map', '0:a:0', '-vn', '-ac', '2']
  args.push('-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1')

  const proc = spawn(bin, args)
  const acc = new PeakAccumulator(2)
  let stderr = ''
  const done = new Promise<WaveformPeaks>((resolve, reject) => {
    proc.stdout.on('data', (d: Buffer) => acc.push(d))
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString()
    })
    proc.on('error', reject)
    proc.on('close', (code, signal) => {
      if (active?.proc === proc) active = null
      if (preparing?.proc === proc) preparing = null
      if (signal) return reject(new Error('cancelled'))
      if (code !== 0) {
        const lines = stderr.trim().split('\n')
        const msg = lines.filter((l) => /error|invalid|no such/i.test(l)).pop() ?? lines.pop()
        return reject(new Error(msg || `ffmpeg exited ${code}`))
      }
      const peaks = acc.finish()
      const rate = inputSampleRate(stderr)
      const duration = rate ? acc.frames / rate : null
      try {
        const head = Buffer.alloc(8)
        head.writeDoubleLE(duration ?? -1, 0)
        const bytes = Buffer.concat([head, Buffer.from(peaks.buffer)])
        if (persistent) publishPeaks(file, staging => writeFileSync(staging, bytes))
        else writeFileSync(file, bytes)
      } catch (error) {
        if (persistent) return reject(error)
      }
      resolve({ peaks, duration })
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
