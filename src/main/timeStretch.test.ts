import { Phat } from '../shared/phat'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { exportRegion, getFfmpegPath } from './export'
import { processTimeStretch } from './timeStretchPipeline'
import { prepareProToolsTransfer } from './proToolsTransfer'
import type { TimeStretchRender } from '../shared/timeStretch'

// The process boundary is exercised separately against the compiled worker.
// These tests run the real decoder, DSP, encoder and transfer registry.
vi.mock('./timeStretchRender', async () => ({
  renderTimeStretch: (await import('./timeStretchPipeline')).processTimeStretch
}))

let root: string
const sampleRate = 48000
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'slip-tce-'))
})
afterEach(async () => {
  vi.resetModules()
  await rm(root, { recursive: true, force: true })
})

async function tone(seconds = 2, channels = 1): Promise<string> {
  const frames = Math.round(seconds * sampleRate),
    bytes = Buffer.alloc(44 + frames * channels * 4)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(3, 20)
  bytes.writeUInt16LE(channels, 22)
  bytes.writeUInt32LE(sampleRate, 24)
  bytes.writeUInt32LE(sampleRate * channels * 4, 28)
  bytes.writeUInt16LE(channels * 4, 32)
  bytes.writeUInt16LE(32, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(frames * channels * 4, 40)
  for (let f = 0; f < frames; f++)
    for (let c = 0; c < channels; c++)
      bytes.writeFloatLE(
        0.3 * Math.sin((2 * Math.PI * 440 * f) / sampleRate) * (c % 2 ? -1 : 1),
        44 + (f * channels + c) * 4
      )
  const path = join(root, 'source.wav')
  await writeFile(path, bytes)
  return path
}

async function samples(path: string, channels = 1): Promise<Float32Array[]> {
  const bytes = execFileSync(
    getFfmpegPath()!,
    ['-v', 'error', '-i', path, '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'],
    { maxBuffer: 64 * 1024 * 1024 }
  )
  const result = Array.from(
    { length: channels },
    () => new Float32Array(bytes.length / channels / 4)
  )
  for (let f = 0; f < result[0].length; f++)
    for (let c = 0; c < channels; c++) result[c][f] = bytes.readFloatLE((f * channels + c) * 4)
  return result
}
function frequency(data: Float32Array): number {
  const a = Math.floor(data.length * 0.25),
    b = Math.floor(data.length * 0.75)
  let crossings = 0
  for (let i = a + 1; i < b; i++) if (data[i - 1] < 0 && data[i] >= 0) crossings++
  return (crossings * sampleRate) / (b - a)
}
function config(source: string, output: string, rate: number, channels = 1): TimeStretchRender {
  return {
    ffmpeg: getFfmpegPath()!,
    sampleRate,
    channels,
    rate,
    decodeArgs: [
      '-v',
      'error',
      '-nostdin',
      '-i',
      source,
      '-c:a',
      'pcm_f32le',
      '-f',
      'f32le',
      'pipe:1'
    ],
    encodeArgs: [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'f32le',
      '-ar',
      String(sampleRate),
      '-ac',
      String(channels),
      '-i',
      'pipe:0',
      '-c:a',
      'pcm_f32le',
      output
    ]
  }
}

it.each([0.5, 2, 3])(
  'preserves 440 Hz pitch and exact output duration at speed %s',
  async (rate) => {
    const source = await tone(),
      original = await readFile(source),
      output = join(root, 'tce.wav')
    await processTimeStretch({
      ...config(source, output, rate),
      expectedInputFrames: 96000,
      outputFrames: Math.round(96000 / rate)
    })
    const [data] = await samples(output)
    expect(data.length).toBe(Math.round(96000 / rate))
    expect(frequency(data)).toBeCloseTo(440, -1)
    expect(await readFile(source)).toEqual(original)
  }
)

it('prints the same PHAT samples as 128-frame preview blocks and keeps the dry source and cache separate', async () => {
  const sourcePath = await tone(.33, 2)
  const original = await readFile(sourcePath)
  const profile = { sampleRate, bitDepth: 32 as const, channels: 'interleaved' as const }
  const request = { sourcePath, profile, region: null }
  const dry = await prepareProToolsTransfer(request, root)
  const wet = await prepareProToolsTransfer({ ...request, phat: true }, root)
  expect(wet.files[0].path).toContain('__phat')
  expect(wet.files[0].path).not.toBe(dry.files[0].path)
  expect(wet.outputFrames).toBe(dry.outputFrames)
  const expected = await samples(sourcePath, 2)
  const dsp = new Phat(sampleRate)
  for (let i = 0; i < expected[0].length; i += 128) dsp.process(expected.map(ch => ch.subarray(i, i + 128)))
  const actual = await samples(wet.files[0].path, 2)
  expect(actual[0].every((x, i) => Math.abs(x - expected[0][i]) < 1e-6 && x === -actual[1][i])).toBe(true)
  expect((await prepareProToolsTransfer({ ...request, phat: false }, root)).files).toEqual(dry.files)
  expect(await readFile(sourcePath)).toEqual(original)
})

it.each([false, true])('renders PHAT after speed processing, preservePitch=%s', async preservePitch => {
  const sourcePath = await tone(1)
  const profile = { sampleRate, bitDepth: 32 as const, channels: 'interleaved' as const }
  const request = { sourcePath, profile, region: { start: .1, end: .7 }, preservePitch, varispeed: .5 }
  const dry = await prepareProToolsTransfer(request, root)
  const wet = await prepareProToolsTransfer({ ...request, phat: true, clipGainDb: -6 }, root)
  expect(wet.outputFrames).toBe(57600)
  const expected = await samples(dry.files[0].path)
  new Phat(sampleRate).process(expected)
  const [actual] = await samples(wet.files[0].path)
  expect(actual.every((x, i) => Math.abs(x - expected[0][i] * 10 ** (-6 / 20)) < .0001)).toBe(true)
})

it('supports the -99% limit without changing pitch or generating nonfinite samples', async () => {
  const source = await tone(0.2),
    output = join(root, 'slow.wav')
  await processTimeStretch(config(source, output, 0.01))
  const [data] = await samples(output)
  expect(data.length).toBe(960000)
  expect(frequency(data)).toBeCloseTo(440, -1)
  expect(data.every(Number.isFinite)).toBe(true)
})

it.each([0.5, 3])(
  'retains audio energy when a clip is shorter than DSP latency (speed %s)',
  async (rate) => {
    const source = await tone(0.03),
      output = join(root, 'short.wav')
    await processTimeStretch(config(source, output, rate))
    const [data] = await samples(output)
    expect(data.length).toBe(Math.round(1440 / rate))
    expect(data.some((v) => Math.abs(v) > 0.01)).toBe(true)
  }
)

it('keeps inverse stereo channels separate and produces deterministic PCM', async () => {
  const source = await tone(1, 2),
    output = join(root, 'stereo.wav'),
    again = join(root, 'again.wav')
  await processTimeStretch(config(source, output, 0.5, 2))
  await processTimeStretch(config(source, again, 0.5, 2))
  expect(await readFile(output)).toEqual(await readFile(again))
  const [left, right] = await samples(output, 2)
  expect(frequency(left)).toBeCloseTo(440, -1)
  const residual = Math.sqrt(left.reduce((sum, v, i) => sum + (v + right[i]) ** 2, 0) / left.length)
  expect(residual).toBeLessThan(0.001)
})

it('renders generic exports with source-time trimming and normalized mono summing', async () => {
  const source = await tone(1, 2),
    output = join(root, 'mono.wav')
  await exportRegion({
    sourcePath: source,
    destPath: output,
    format: 'wav',
    sampleRate,
    bitDepth: 32,
    start: 0.2,
    end: 0.8,
    varispeed: 0.5,
    preservePitch: true,
    sumToMono: true
  })
  const [data] = await samples(output)
  expect(data.length).toBe(57600)
  expect(data.every((v) => Math.abs(v) < 1e-5)).toBe(true)
})

it('preserves all nine source channels', async () => {
  const source = await tone(0.5, 9),
    output = join(root, 'nine.wav')
  await processTimeStretch(config(source, output, 2, 9))
  const data = await samples(output, 9)
  for (const channel of data) {
    expect(channel.length).toBe(12000)
    expect(frequency(channel)).toBeCloseTo(440, -1)
  }
})

it('keeps full handles, maps sync points and reuses TCE media across regions, layouts and restarts', async () => {
  const source = await tone(1, 2)
  const request = {
    sourcePath: source,
    region: { start: 0.2, end: 0.8 },
    varispeed: 0.5,
    preservePitch: true,
    preserveHandles: true,
    clipGainDb: -6,
    syncPoint: { sample: 24000, sampleRate },
    profile: { sampleRate, bitDepth: 32 as const, channels: 'interleaved' as const }
  }
  const first = await prepareProToolsTransfer(request, root)
  expect(first.outputFrames).toBe(96000)
  expect(first.clipRegion).toEqual({ startFrame: 19200, endFrame: 76800 })
  expect(first.syncOffsetFrames).toBe(28800)
  const repeated = await prepareProToolsTransfer(
    { ...request, region: { start: 0.1, end: 0.9 } },
    root
  )
  expect(repeated.files).toEqual(first.files)
  const split = await prepareProToolsTransfer(
    { ...request, profile: { ...request.profile, channels: 'split-mono' } },
    root
  )
  const uid = (path: string): string => basename(path).match(/_([a-f0-9]{12})(?:\.[LR])?\.wav$/)![1]
  expect(uid(split.files[0].path)).toBe(uid(first.files[0].path))
  expect(await samples(split.files[0].path)).toEqual([(await samples(first.files[0].path, 2))[0]])
  const files = (await readdir(root)).sort()
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  expect((await restarted.prepareProToolsTransfer(request, root)).files).toEqual(first.files)
  expect((await readdir(root)).sort()).toEqual(files)
  const varispeed = await restarted.prepareProToolsTransfer(
    { ...request, preservePitch: false },
    root
  )
  expect(uid(varispeed.files[0].path)).not.toBe(uid(first.files[0].path))
  const unity = await restarted.prepareProToolsTransfer({ ...request, varispeed: 1 }, root)
  expect(
    (
      await restarted.prepareProToolsTransfer(
        { ...request, varispeed: 1, preservePitch: false },
        root
      )
    ).files
  ).toEqual(unity.files)
})

it('rejects unavailable source bounds instead of publishing padded media', async () => {
  const source = await tone(0.1),
    output = join(root, 'invalid.wav')
  await expect(
    processTimeStretch({
      ...config(source, output, 0.5),
      expectedInputFrames: 9600,
      outputFrames: 19200
    })
  ).rejects.toThrow('outside')
})

it('cancels cooperatively and waits for both writers to close', async () => {
  const source = await tone(5),
    output = join(root, 'cancel.wav'),
    controller = new AbortController()
  await expect(
    processTimeStretch(config(source, output, 0.5), {
      signal: controller.signal,
      report: (progress) => {
        if ((progress.completed ?? 0) > 0) controller.abort(new Error('test cancellation'))
      }
    })
  ).rejects.toThrow('test cancellation')
  const size = (await stat(output).catch(() => undefined))?.size
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect((await stat(output).catch(() => undefined))?.size).toBe(size)
})

it.each([1, 2])('adds a full VERB tail to a %i-channel Spot selection without following audio', async channels => {
  const sourcePath = await tone(.5, channels)
  const original = await readFile(sourcePath)
  const profile = { sampleRate, bitDepth: 32 as const, channels: 'interleaved' as const }
  const request = { sourcePath, profile, region: {start: .1, end: .3}, preserveHandles: true, phat: true }
  const result = await prepareProToolsTransfer({ ...request, verb: 'small' }, root)
  expect(result.outputFrames).toBe(9600 + 31200 - 1)
  expect(result.clipRegion).toBeUndefined()
  expect(result.files[0].channels).toBe(channels)
  expect(result.files[0].path).toContain('__phat__verb-small')
  const pcm = await samples(result.files[0].path, channels)
  expect(pcm[0].slice(9600).some(x => Math.abs(x) > .00001)).toBe(true)
  expect(pcm[0].every(Number.isFinite)).toBe(true)
  const other = await prepareProToolsTransfer({ ...request, verb: 'med', sumToMono: true, varispeed: .5, preservePitch: true }, root)
  expect(other.files[0].channels).toBe(1)
  expect(other.outputFrames).toBe(19200 + 86400 - 1)
  expect(other.files[0].path).not.toBe(result.files[0].path)
  expect(await readFile(sourcePath)).toEqual(original)
}, 20000)
