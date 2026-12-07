import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { decodeSpectrogram, encodeSpectrogram, spectralFrequency, SPECTRAL_BINS } from '../shared/spectral'
import * as audioExport from './export'

const state = vi.hoisted(() => ({ folder: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.folder } }))
const { getSpectrogram, SpectralAccumulator, suspendSpectralWork, trimSpectralCache, serveSpectrogram } = await import('./spectrogram')

beforeEach(async () => { state.folder = await mkdtemp(join(tmpdir(), 'slip-spectral-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  expect(dirname(state.folder)).toBe(tmpdir())
  expect(basename(state.folder).startsWith('slip-spectral-')).toBe(true)
  await rm(state.folder, { recursive: true, force: true })
})

async function wave(name: string, channels: number, sample: (frame: number, channel: number) => number, rate = 48000, seconds = 1): Promise<string> {
  const frames = Math.round(seconds * rate), bytes = Buffer.alloc(44 + frames * channels * 4)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(channels, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * channels * 4, 28)
  bytes.writeUInt16LE(channels * 4, 32); bytes.writeUInt16LE(32, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40)
  for (let frame = 0; frame < frames; frame++)
    for (let channel = 0; channel < channels; channel++) bytes.writeFloatLE(sample(frame, channel), 44 + (frame * channels + channel) * 4)
  const path = join(state.folder, name)
  await writeFile(path, bytes)
  return path
}

// Includes cold FFmpeg startup and two analyses while other native/database suites may be running.
it('keeps a true time/frequency view of opposite-phase stereo without changing its audio', async () => {
  const source = await wave('opposite.wav', 2, (frame, channel) => .5 * Math.sin(2 * Math.PI * (frame < 24000 ? 100 : 8000) * frame / 48000) * (channel ? -1 : 1))
  const original = await readFile(source), data = await getSpectrogram(source)
  expect(data).toMatchObject({ height: 192, minHz: 40, maxHz: 16000, sourceChannels: 2, start: 0, seconds: null })
  const maximum = (x: number, low: number, high: number): number => {
    let peak = 0
    for (let row = 0; row < data.height; row++) {
      const hz = spectralFrequency(1 - row / (data.height - 1))
      if (hz >= low && hz <= high) peak = Math.max(peak, data.magnitudes[row * data.width + x])
    }
    return peak
  }
  const early = Math.floor(data.width / 4), late = Math.floor(data.width * .75)
  expect(maximum(early, 60, 200)).toBeGreaterThan(180)
  expect(maximum(late, 6000, 10000)).toBeGreaterThan(180)
  expect(maximum(early, 6000, 10000)).toBeLessThan(maximum(early, 60, 200))
  expect(maximum(late, 60, 200)).toBeLessThan(maximum(late, 6000, 10000))
  const window = await getSpectrogram(source, .6, .2)
  expect(window.width).toBeLessThan(data.width)
  let bass = 0, treble = 0
  for (let row = 0; row < window.height; row++) {
    const hz = spectralFrequency(1 - row / (window.height - 1))
    const peak = Math.max(...window.magnitudes.slice(row * window.width, (row + 1) * window.width))
    if (hz < 200) bass = Math.max(bass, peak)
    if (hz > 6000 && hz < 10000) treble = Math.max(treble, peak)
  }
  expect(treble).toBeGreaterThan(bass + 20)
  expect(await readFile(source)).toEqual(original)
}, 30_000)

it.each([9, 32])('includes energy from the last of %s channels in the single global view', async channels => {
  const source = await wave('many.wav', channels, (frame, channel) => channel === channels - 1 ? .3 * Math.sin(2 * Math.PI * 1000 * frame / 48000) : 0, 48000, .2)
  const data = await getSpectrogram(source)
  expect(data.sourceChannels).toBe(channels)
  expect(Math.max(...data.magnitudes)).toBeGreaterThan(180)
})

it('supports logical split audio, windows and cache invalidation after a member changes', async () => {
  const left = await wave('split.L.wav', 1, frame => .4 * Math.sin(2 * Math.PI * 200 * frame / 48000))
  const right = await wave('split.R.wav', 1, frame => .4 * Math.sin(2 * Math.PI * 4000 * frame / 48000))
  const first = await getSpectrogram(left, .2, .3)
  expect(first).toMatchObject({ start: .2, seconds: .3, sourceChannels: 2 })
  const original = await readFile(right)
  await wave('split.R.wav', 1, frame => .4 * Math.sin(2 * Math.PI * 8000 * frame / 48000))
  const changed = await getSpectrogram(left, .2, .3)
  expect(changed.magnitudes).not.toEqual(first.magnitudes)
  expect(await readdir(join(state.folder, 'cache', 'spectral'))).toHaveLength(2)
  expect(await readFile(right)).not.toEqual(original)
})

it.each([8000, 8001])('keeps silence transparent and respects the Nyquist limit at %s Hz', async rate => {
  const source = await wave('silence.wav', 1, () => 0, rate, .2)
  const data = await getSpectrogram(source)
  expect(data.maxHz).toBe(4000)
  expect(data.magnitudes.every(value => value === 0)).toBe(true)
  expect(decodeSpectrogram(encodeSpectrogram(data))).toEqual(data)
})

it('reuses the compact cache without launching a decoder and regenerates malformed caches', async () => {
  const source = await wave('cache.wav', 1, frame => .4 * Math.sin(2 * Math.PI * 1000 * frame / 48000), 48000, .2)
  const first = await getSpectrogram(source)
  const decoder = vi.spyOn(audioExport, 'getFfmpegPath').mockReturnValue(join(state.folder, 'absent-decoder'))
  expect(await getSpectrogram(source)).toEqual(first)
  expect(decoder).not.toHaveBeenCalled()
  decoder.mockRestore()
  const folder = join(state.folder, 'cache', 'spectral'), [name] = await readdir(folder)
  expect((await readFile(join(folder, name))).length).toBeLessThanOrEqual(36 + 1024 * 192)
  await writeFile(join(folder, name), Buffer.from('corrupt'))
  expect(await getSpectrogram(source)).toEqual(first)
})

it('resumes after disk-priority work and cancels while waiting without decoding', async () => {
  const source = await wave('priority.wav', 1, () => .1, 48000, .2)
  const pending = getSpectrogram(source)
  const resume = suspendSpectralWork()
  await new Promise<void>(resolve => setImmediate(resolve)); resume(); resume()
  await expect(pending).resolves.toMatchObject({ sourceChannels: 1 })
  const release = suspendSpectralWork(), controller = new AbortController()
  const decoder = vi.spyOn(audioExport, 'getFfmpegPath')
  const waiting = getSpectrogram(source, .01, .1, controller.signal)
  controller.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  release()
  expect(decoder).not.toHaveBeenCalled()
})

it('keeps long spectral streams bounded while preserving a late transient', () => {
  const frame = Buffer.alloc(1024 * 3), accumulator = new SpectralAccumulator(1, 16000)
  for (let i = 0; i < 5000; i++) { frame.fill(i === 4999 ? 240 : 0, 0, 1024); accumulator.push(frame) }
  const result = accumulator.finish()
  expect(result.width).toBe(1024)
  expect(result.magnitudes).toHaveLength(1024 * SPECTRAL_BINS)
  expect(result.magnitudes[1023]).toBe(240)
  expect(result.magnitudes[0]).toBe(0)
  expect(() => { const broken = new SpectralAccumulator(1, 16000); broken.push(Buffer.alloc(3)); broken.finish() }).toThrow('Incomplete')
})

it('trims oldest cached visualizations to the shared budget without deleting unrelated files', async () => {
  const source = await wave('trim.wav', 1, () => .1, 48000, .1)
  await getSpectrogram(source)
  const folder = join(state.folder, 'cache', 'spectral')
  for (let i = 1; i <= 3; i++) {
    const path = join(folder, String(i).repeat(64) + '.bin')
    await writeFile(path, Buffer.alloc(1000)); await utimes(path, new Date(i * 1000), new Date(i * 1000))
  }
  await writeFile(join(folder, 'unrelated.txt'), 'Keep')
  await trimSpectralCache(8192)
  expect(await readFile(join(folder, 'unrelated.txt'), 'utf8')).toBe('Keep')
  const files = (await readdir(folder)).filter(name => name.endsWith('.bin'))
  let size = 0
  for (const file of files) size += Math.ceil((await readFile(join(folder, file))).length / 4096) * 4096
  expect(size).toBeLessThanOrEqual(8192)
  expect(files).toContain('3'.repeat(64) + '.bin')
  expect(files).not.toContain('1'.repeat(64) + '.bin')
})

it('validates protocol bounds, codec headers and cancellation', async () => {
  const source = await wave('protocol.wav', 1, () => .1, 48000, .1)
  const response = await serveSpectrogram(source, new URLSearchParams(), new Headers({ origin: 'null' }), 'null', new AbortController().signal)
  expect(response.status).toBe(200)
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('null')
  const bytes = new Uint8Array(await response.arrayBuffer())
  expect(decodeSpectrogram(bytes).minHz).toBe(40)
  bytes[4] = 255; bytes[5] = 255
  expect(() => decodeSpectrogram(bytes)).toThrow('dimensions')
  expect((await serveSpectrogram(source, new URLSearchParams({ seconds: '-1' }), new Headers(), 'null', new AbortController().signal)).status).toBe(400)
  const controller = new AbortController(); controller.abort()
  expect((await serveSpectrogram(source, new URLSearchParams(), new Headers(), 'null', controller.signal)).status).toBe(499)
})
