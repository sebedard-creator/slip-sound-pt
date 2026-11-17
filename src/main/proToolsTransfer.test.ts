import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getFfmpegPath } from './export'
import { prepareProToolsTransfer } from './proToolsTransfer'
import type { ProToolsTransferRequest } from '../shared/proTools'
import { DEFAULT_PROCESSING } from '../shared/processing'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'slip-protools-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function wavChannels(bytes: Buffer): Map<string, Buffer> {
  const chunks = new Map<string, Buffer>()
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const length = bytes.readUInt32LE(offset + 4)
    chunks.set(bytes.toString('ascii', offset, offset + 4), bytes.subarray(offset + 8, offset + 8 + length))
    offset += 8 + length + length % 2
  }
  return chunks
}

async function stereo(): Promise<{ sourcePath: string; bytes: Buffer }> {
  const frames = 1600
  const bytes = Buffer.alloc(44 + frames * 4)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(192000, 28)
  bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 4, 40)
  for (let i = 0; i < frames; i++) {
    bytes.writeInt16LE(i - 800, 44 + i * 4)
    bytes.writeInt16LE(800 - i * 2, 46 + i * 4)
  }
  const sourcePath = join(root, 'stereo fixture.wav')
  await writeFile(sourcePath, bytes)
  return { sourcePath, bytes }
}

it('cuts exact source samples, verifies the BWF placement and leaves the source intact', async () => {
  const { sourcePath, bytes } = await stereo()
  const spot = { timeReference: 172800013, track: 'FX 1' }
  const transfer = await prepareProToolsTransfer({
    sourcePath, profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' },
    region: { start: 137 / 48000, end: 651 / 48000 }, spot
  }, root)
  expect(transfer).toMatchObject({ startSample: 137, endSample: 651, outputFrames: 514, sourceChannels: 2 })
  const chunks = wavChannels(await readFile(transfer.files[0].path))
  expect(chunks.get('data')!.equals(bytes.subarray(44 + 137 * 4, 44 + 651 * 4))).toBe(true)
  expect(chunks.get('bext')?.readBigUInt64LE(338)).toBe(172800013n)
  expect((await readFile(sourcePath)).equals(bytes)).toBe(true)
  const manifest = JSON.parse(await readFile(join(transfer.folder, 'transfer.json'), 'utf8'))
  expect(manifest.spot).toMatchObject({ mode: 'manual-bwf', unit: 'samples-since-midnight', ...spot })
  expect(manifest.files[0].path).toBe('stereo fixture.wav')
  expect(await readdir(transfer.folder)).toHaveLength(2)
}, 15000)

it('converts 5.1 to the session rate and preserves channel identity in interleaved and split WAVs', async () => {
  const sourcePath = join(root, 'surround.wav')
  const tones = [211, 337, 433, 71, 613, 719]
  const signal = tones.map(hz => `0.2*sin(2*PI*${hz}*t)`).join('|')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    `aevalsrc=${signal}:s=48000:d=1:c=5.1`, '-c:a', 'pcm_s24le', sourcePath])
  const request: ProToolsTransferRequest = {
    sourcePath, profile: { sampleRate: 44100, bitDepth: 24, channels: 'interleaved' },
    region: { start: 0.25, end: 0.75 }
  }
  const interleaved = await prepareProToolsTransfer(request, root)
  const split = await prepareProToolsTransfer({ ...request, profile: { ...request.profile, channels: 'split-mono' } }, root)
  expect(interleaved.files[0]).toMatchObject({ channels: 6, channelMask: 63 })
  expect(interleaved.outputFrames).toBe(22050)
  expect(split.outputFrames).toBe(22050)
  expect(split.files.map(file => file.channels)).toEqual([1, 1, 1, 1, 1, 1])
  const multi = wavChannels(await readFile(interleaved.files[0].path)).get('data')!
  for (const [index, file] of split.files.entries()) {
    const mono = wavChannels(await readFile(file.path)).get('data')!
    let maxDifference = 0
    for (let sample = 1000; sample < 3048; sample++) {
      const value = mono.readIntLE(sample * 3, 3)
      maxDifference = Math.max(maxDifference, Math.abs(value - multi.readIntLE(sample * 18 + index * 3, 3)))
    }
    expect(maxDifference).toBeLessThanOrEqual(1)
    const scores = tones.map(hz => {
      let sine = 0
      let cosine = 0
      for (let sample = 0; sample < 2048; sample++) {
        const offset = (1000 + sample) * 3
        const value = mono.readIntLE(offset, 3)
        const phase = sample * hz * Math.PI * 2 / 44100
        sine += value * Math.sin(phase)
        cosine += value * Math.cos(phase)
      }
      return Math.hypot(sine, cosine)
    })
    expect(scores.indexOf(Math.max(...scores))).toBe(index)
  }
}, 20000)

it('publishes unique whole-file transfers and leaves no bundle on failure', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = {
    sourcePath, profile: { sampleRate: 48000, bitDepth: 32, channels: 'interleaved' }, region: null
  }
  const [a, b] = await Promise.all([
    prepareProToolsTransfer(request, root), prepareProToolsTransfer(request, root)
  ])
  expect(a.folder).not.toBe(b.folder)
  expect(a.outputFrames).toBe(1600)
  const before = (await readdir(root)).sort()
  await expect(prepareProToolsTransfer({ ...request, region: { start: 0.001, end: 4 } }, root)).rejects.toThrow('region')
  await expect(prepareProToolsTransfer({ ...request, spot: { timeReference: 1.5, track: '' } }, root)).rejects.toThrow('BWF')
  expect((await readdir(root)).sort()).toEqual(before)
}, 15000)

it('spots a selected region with EQ baked in at the session format', async () => {
  const sourcePath = join(root, 'two tones.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.2*sin(2*PI*200*t)|0.2*sin(2*PI*5000*t):s=48000:d=1:c=stereo',
    '-c:a', 'pcm_s24le', sourcePath])
  const bytes = await readFile(sourcePath)
  const transfer = await prepareProToolsTransfer({
    sourcePath, profile: { sampleRate: 44100, bitDepth: 32, channels: 'interleaved' },
    region: { start: 0.25, end: 0.75 }
  }, root, {
    ...DEFAULT_PROCESSING,
    enabled: true,
    eq: DEFAULT_PROCESSING.eq.map((band, i) => i === 2
      ? { ...band, filter: 'lowpass', frequency: 1000, q: 0.71 }
      : band)
  })
  expect(transfer).toMatchObject({ startSample: 12000, endSample: 36000, outputFrames: 22050 })
  expect(transfer.files[0]).toMatchObject({ channels: 2, channelMask: 3 })
  expect(transfer.files[0].path).toContain('__FX.wav')
  const data = wavChannels(await readFile(transfer.files[0].path)).get('data')!
  const peaks = [0, 0]
  for (let i = 500; i < 22000; i++) {
    for (let ch = 0; ch < 2; ch++) {
      peaks[ch] = Math.max(peaks[ch], Math.abs(data.readFloatLE(i * 8 + ch * 4)))
    }
  }
  expect(peaks[0]).toBeGreaterThan(0.18)
  expect(peaks[1]).toBeLessThan(0.012)
  expect(await readFile(sourcePath)).toEqual(bytes)
}, 15000)
