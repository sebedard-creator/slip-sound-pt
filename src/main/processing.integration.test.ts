// Runs the real bundled ffmpeg over generated signals and checks the audio that comes out.
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import ffmpegPath from 'ffmpeg-static'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportRegion } from './export'

let dir: string
const RATE = 48000

function generate(name: string, expr: string, seconds: number): string {
  const out = join(dir, name)
  execFileSync(ffmpegPath as string, [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='${expr}':d=${seconds}:s=${RATE}`,
    '-c:a',
    'pcm_f32le',
    out
  ])
  return out
}

interface Wav {
  channels: number
  rate: number
  bits: number
  data: Float32Array[]
}

// Reads the float or 24-bit WAVs ffmpeg writes (fmt chunk, then data chunk).
function readWav(path: string): Wav {
  const b = readFileSync(path)
  let pos = 12
  let channels = 0
  let rate = 0
  let bits = 0
  let fmt = 0
  while (pos < b.length) {
    const id = b.toString('ascii', pos, pos + 4)
    const size = b.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'fmt ') {
      fmt = b.readUInt16LE(body)
      channels = b.readUInt16LE(body + 2)
      rate = b.readUInt32LE(body + 4)
      bits = b.readUInt16LE(body + 14)
      if (fmt === 0xfffe) fmt = b.readUInt16LE(body + 24)
    } else if (id === 'data') {
      const bytes = bits / 8
      const frames = Math.floor(size / (bytes * channels))
      const data = Array.from({ length: channels }, () => new Float32Array(frames))
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < channels; c++) {
          const o = body + (i * channels + c) * bytes
          data[c][i] = fmt === 3 ? b.readFloatLE(o) : b.readIntLE(o, 3) / 8388608
        }
      }
      return { channels, rate, bits, data }
    }
    pos = body + size + (size % 2)
  }
  throw new Error('no data chunk')
}

async function render(
  source: string,
  varispeed = 1,
  opts: { bitDepth?: 24 | 32 } = {}
): Promise<Wav> {
  const dest = join(dir, `out-${Math.random().toString(36).slice(2)}.wav`)
  await exportRegion({
    sourcePath: source,
    destPath: dest,
    format: 'wav',
    sampleRate: RATE,
    bitDepth: opts.bitDepth ?? 32,
    varispeed
  })
  return readWav(dest)
}

const seconds = (w: Wav): number => w.data[0].length / w.rate
const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
const rms = (x: Float32Array): number => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length)
// Rising zero crossings per second ≈ frequency.
function frequency(x: Float32Array, rate: number): number {
  let n = 0
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++
  return n / (x.length / rate)
}

let tone: string
let swell: string
let stereo: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'slip-proc-test-'))
  tone = generate('tone.wav', '0.5*sin(2*PI*440*t)', 2)
  // Gets louder over time, so reversing is easy to detect.
  swell = generate('swell.wav', '0.45*t*sin(2*PI*440*t)', 2)
  stereo = generate('stereo.wav', '0.5*sin(2*PI*440*t)|0.5*sin(2*PI*440*t)', 2)
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('varispeed with real ffmpeg', () => {
  it('leaves audio untouched at normal speed', async () => {
    const w = await render(tone)
    expect(seconds(w)).toBeCloseTo(2, 2)
    expect(peak(w.data[0])).toBeCloseTo(0.5, 2)
  })

  it.each([0.5, 1.5, 2, 3])('links pitch and duration at %sx', async rate => {
    const w = await render(tone, rate)
    expect(Math.abs(seconds(w) - 2 / rate)).toBeLessThan(1 / RATE)
    expect(Math.abs(frequency(w.data[0], w.rate) - 440 * rate)).toBeLessThan(2)
    expect(peak(w.data[0])).toBeCloseTo(0.5, 2)
  })

  it('supports -99% with a hundredfold duration', async () => {
    const short = generate('short.wav', '0.4*sin(2*PI*440*t)', 0.1)
    const w = await render(short, 0.01)
    expect(seconds(w)).toBeCloseTo(10, 3)
    expect(Math.abs(frequency(w.data[0], w.rate) - 4.4)).toBeLessThan(0.2)
  })

  it('trims in source coordinates before changing speed', async () => {
    const dest = join(dir, 'region.wav')
    await exportRegion({ sourcePath: swell, destPath: dest, format: 'wav', sampleRate: RATE,
      bitDepth: 32, start: 0.5, end: 1.5, varispeed: 0.5 })
    const w = readWav(dest)
    expect(seconds(w)).toBeCloseTo(2, 3)
    expect(Math.abs(frequency(w.data[0], w.rate) - 220)).toBeLessThanOrEqual(1)
    expect(rms(w.data[0].subarray(-4800))).toBeGreaterThan(rms(w.data[0].subarray(0, 4800)) * 2)
  })

  it('preserves eight independent channels at the destination rate', async () => {
    const multi = generate('eight.wav', Array.from({ length: 8 }, (_, ch) =>
      `${0.08 * (ch + 1)}*sin(2*PI*${200 * (ch + 1)}*t)`).join('|'), 0.5)
    const dest = join(dir, 'eight-out.wav')
    await exportRegion({ sourcePath: multi, destPath: dest, format: 'wav', sampleRate: 44100,
      bitDepth: 32, varispeed: 0.5 })
    const w = readWav(dest)
    expect(w.channels).toBe(8)
    expect(w.rate).toBe(44100)
    expect(seconds(w)).toBeCloseTo(1, 3)
    for (let ch = 0; ch < 8; ch++) {
      expect(Math.abs(frequency(w.data[ch], w.rate) - 100 * (ch + 1))).toBeLessThan(2)
      expect(peak(w.data[ch])).toBeCloseTo(0.08 * (ch + 1), 2)
    }
  })

  it('exports AIFF through the decoder when the fast header reader has no sample rate', async () => {
    const source = join(dir, 'aiff-source.aiff')
    // Build a PCM AIFF fixture directly: the Monterey FFmpeg supports reading
    // AIFF, but deliberately only encodes the application's WAV/OGG outputs.
    const frames = RATE * 2
    const fixture = Buffer.alloc(54 + frames * 2)
    fixture.write('FORM')
    fixture.writeUInt32BE(fixture.length - 8, 4)
    fixture.write('AIFFCOMM', 8)
    fixture.writeUInt32BE(18, 16)
    fixture.writeUInt16BE(1, 20)
    fixture.writeUInt32BE(frames, 22)
    fixture.writeUInt16BE(16, 26)
    // 48000 Hz in AIFF's 80-bit extended floating-point representation.
    Buffer.from('400ebb80000000000000', 'hex').copy(fixture, 28)
    fixture.write('SSND', 38)
    fixture.writeUInt32BE(8 + frames * 2, 42)
    for (let i = 0; i < frames; i++) {
      fixture.writeInt16BE(Math.round(16384 * Math.sin(2 * Math.PI * 440 * i / RATE)), 54 + i * 2)
    }
    writeFileSync(source, fixture)
    const dest = join(dir, 'aiff-export.wav')
    await exportRegion({ sourcePath: source, destPath: dest, format: 'wav', sampleRate: 44100,
      bitDepth: 32, varispeed: 0.5 })
    const w = readWav(dest)
    expect(seconds(w)).toBeCloseTo(4, 3)
    expect(Math.abs(frequency(w.data[0], w.rate) - 220)).toBeLessThan(1)
  })

  it('writes real 24-bit files', async () => {
    const w = await render(stereo, 2, { bitDepth: 24 })
    expect(w.bits).toBe(24)
    expect(w.channels).toBe(2)
  })

  it.each([1, 2, 3, 8])('averages %s correlated channels without raising their peaks', async channels => {
    const source = generate(`correlated-${channels}.wav`, Array(channels).fill('0.95').join('|'), 0.25)
    const original = readFileSync(source)
    const dest = join(dir, `mono-${channels}.wav`)
    await exportRegion({ sourcePath: source, destPath: dest, format: 'wav', sampleRate: RATE,
      bitDepth: 32, sumToMono: true })
    const w = readWav(dest)
    expect(w.channels).toBe(1)
    expect(seconds(w)).toBeCloseTo(0.25, 4)
    expect(peak(w.data[0])).toBeCloseTo(0.95, 5)
    expect(readFileSync(source)).toEqual(original)
  })

  it('includes all eight channels equally in the mono output', async () => {
    const source = generate('independent-eight.wav', Array.from({ length: 8 }, (_, ch) =>
      `0.4*sin(2*PI*${200 * (ch + 1)}*t)`).join('|'), 0.25)
    const dest = join(dir, 'independent-mono.wav')
    await exportRegion({ sourcePath: source, destPath: dest, format: 'wav', sampleRate: RATE,
      bitDepth: 32, sumToMono: true })
    const input = readWav(source)
    const output = readWav(dest)
    expect(output.channels).toBe(1)
    let maxDifference = 0
    for (let frame = 0; frame < output.data[0].length; frame++) {
      const average = input.data.reduce((sum, channel) => sum + channel[frame] / 8, 0)
      maxDifference = Math.max(maxDifference, Math.abs(output.data[0][frame] - average))
    }
    expect(maxDifference).toBeLessThan(0.000001)
  })

  it('cancels opposite-polarity channels and combines mono with source trimming and varispeed', async () => {
    const source = generate('opposite.wav', '0.9*sin(2*PI*440*t)|-0.9*sin(2*PI*440*t)', 1)
    const dest = join(dir, 'opposite-mono.wav')
    await exportRegion({ sourcePath: source, destPath: dest, format: 'wav', sampleRate: 44100,
      bitDepth: 32, start: 0.25, end: 0.75, varispeed: 0.5, sumToMono: true })
    const w = readWav(dest)
    expect(w.channels).toBe(1)
    expect(w.rate).toBe(44100)
    expect(seconds(w)).toBeCloseTo(1, 4)
    expect(peak(w.data[0])).toBeLessThan(0.000001)
  })

  it.each([0, -1, 3.01, NaN, Infinity])('rejects invalid rate %s before rendering', async rate => {
    await expect(render(tone, rate)).rejects.toThrow('Varispeed')
  })
})
