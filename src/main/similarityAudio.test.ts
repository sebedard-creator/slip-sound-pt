import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { analyzeSimilarityAudio, similarityExcerpt } from './similarityAudio'
import { audioSourceVersion } from './audioSource'
import { getFfmpegPath } from './export'
import { SIMILARITY_DIMENSIONS, SIMILARITY_SAMPLE_RATE } from '../shared/similarity'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'slip-clap-region-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const bin = getFfmpegPath()!
const rate = SIMILARITY_SAMPLE_RATE
const basis = (index = 0): Float32Array => {
  const value = new Float32Array(SIMILARITY_DIMENSIONS); value[index] = 1; return value
}

it('retains the existing whole-file fingerprint format while keeping selection fingerprints separate', async () => {
  const path = await wave('whole.wav', .25, 1, () => .2)
  const source = { path, channels: 1, duration: .25, stamp: await audioSourceVersion(path) }
  const encode = async (): Promise<Float32Array> => basis()
  const signal = new AbortController().signal, cooperate = async (): Promise<void> => {}
  const whole = await analyzeSimilarityAudio(source, bin, encode, signal, cooperate)
  const expected = createHash('sha256').update('0.25').update('0')
    .update(Buffer.from(new Float32Array(rate / 4).fill(.95).buffer)).digest('hex')
  expect(whole.fingerprint).toBe(expected)
  const selected = await analyzeSimilarityAudio(source, bin, encode, signal, cooperate, { start: 0, end: .25 })
  expect(selected.vector).toEqual(whole.vector)
  expect(selected.fingerprint).not.toBe(whole.fingerprint)
})

async function wave(name: string, seconds: number, channels: number,
  sample: (frame: number, channel: number) => number): Promise<string> {
  const frames = Math.round(seconds * rate), bytes = Buffer.alloc(44 + frames * channels * 4)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(channels, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * channels * 4, 28)
  bytes.writeUInt16LE(channels * 4, 32); bytes.writeUInt16LE(32, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(frames * channels * 4, 40)
  for (let frame = 0; frame < frames; frame++) for (let channel = 0; channel < channels; channel++)
    bytes.writeFloatLE(sample(frame, channel), 44 + (frame * channels + channel) * 4)
  const path = join(root, name); await writeFile(path, bytes); return path
}

it.each([false, true])('encodes only exact selected samples, retaining opposite-phase interleaved/split audio (%s)', async split => {
  const startFrame = 12006, frames = 6000
  const sample = (frame: number, channel: number): number => {
    const value = frame >= startFrame && frame < startFrame + frames
      ? .5 * Math.sin(2 * Math.PI * (frame - startFrame) / 120) : .9
    return channel ? -value : value
  }
  const path = await wave(split ? 'source.L.wav' : 'source.wav', 2, split ? 1 : 2, sample)
  if (split) await wave('source.R.wav', 2, 1, frame => sample(frame, 1))
  const original = await readFile(path)
  const encode = vi.fn(async (samples: Float32Array) => {
    expect(samples).toHaveLength(frames)
    let maximumError = 0
    for (let frame = 0; frame < frames; frame++)
      maximumError = Math.max(maximumError, Math.abs(samples[frame] - .95 * Math.sin(2 * Math.PI * frame / 120)))
    expect(maximumError).toBeLessThan(5e-6)
    return basis()
  })
  const result = await analyzeSimilarityAudio({ path, channels: 2, duration: 2, stamp: await audioSourceVersion(path) },
    bin, encode, new AbortController().signal, async () => {},
    { start: startFrame / rate, end: (startFrame + frames) / rate })
  expect(encode).toHaveBeenCalledTimes(1)
  expect(result.vector).toEqual(basis())
  expect(await readFile(path)).toEqual(original)
  // The full build runs many real FFmpeg processes concurrently, including on older Intel Macs.
}, 15000)

it('bounds long-region analysis to three ten-second windows inside In/Out and averages their signatures', async () => {
  const path = await wave('long.wav', 31, 1, frame => {
    const seconds = frame / rate
    return seconds < .5 || seconds >= 30.5 ? -.9 : seconds >= 10.5 && seconds < 20.5 ? -.2 : .2
  })
  const signs: number[] = []
  const result = await analyzeSimilarityAudio({ path, channels: 1, duration: 31, stamp: await audioSourceVersion(path) },
    bin, async samples => {
      expect(samples).toHaveLength(10 * rate)
      const sign = Math.sign(samples[0]); signs.push(sign)
      expect(samples.every(value => Math.abs(value - sign * .95) < 1e-5)).toBe(true)
      return basis(sign > 0 ? 0 : 1)
    }, new AbortController().signal, async () => {}, { start: .5, end: 30.5 })
  expect(signs).toEqual([1, -1, 1])
  expect(result.vector[0]).toBeCloseTo(2 / Math.sqrt(5))
  expect(result.vector[1]).toBeCloseTo(1 / Math.sqrt(5))
})

it('rejects silence, stale audio, out-of-range selections and cancellation instead of searching with other samples', async () => {
  const path = await wave('guarded.wav', 1, 1, frame => frame < rate / 2 ? 0 : .2)
  const source = { path, duration: 1, channels: 1, stamp: await audioSourceVersion(path) }
  const signal = new AbortController().signal, cooperate = async (): Promise<void> => {}
  await expect(analyzeSimilarityAudio(source, bin, async () => basis(), signal, cooperate, { start: 0, end: .25 }))
    .rejects.toThrow('No audible samples')
  await expect(analyzeSimilarityAudio(source, bin, async () => basis(), signal, cooperate, { start: 0, end: 2 }))
    .rejects.toThrow('beyond')
  await expect(analyzeSimilarityAudio(source, bin, async () => {
    const changed = await readFile(path); changed[changed.length - 1] ^= 1; await writeFile(path, changed); return basis()
  }, signal, cooperate, { start: .5, end: .75 })).rejects.toThrow('Audio changed')
  const controller = new AbortController(); controller.abort()
  await expect(similarityExcerpt(bin, path, 1, .5, controller.signal, .25)).rejects.toMatchObject({ name: 'AbortError' })
})
