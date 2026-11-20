import { execFileSync } from 'node:child_process'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { servePreviewAudio } from './previewAudio'
import { getFfmpegPath } from './export'
import type { PreviewAudioInfo } from '../shared/previewAudio'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'slip-stream-preview-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
const headers = new Headers({ origin: 'null' })
async function info(path: string): Promise<PreviewAudioInfo> {
  const response = await servePreviewAudio(
    path,
    new URLSearchParams({ preview: 'info' }),
    headers,
    'null'
  )
  expect(response.status).toBe(200)
  return response.json()
}
function query(version: string, start = 0, seconds = 1, rate = 48000): URLSearchParams {
  return new URLSearchParams({
    preview: 'chunk',
    version,
    start: String(start),
    seconds: String(seconds),
    rate: String(rate)
  })
}

function onsetQuery(version: string, start = 4): URLSearchParams {
  return new URLSearchParams({ preview: 'onset', version, start: String(start), priority: '1' })
}

async function silentWav(channels: number, duration: number): Promise<string> {
  const path = join(root, `silence-${channels}.wav`)
  const frames = Math.round(duration * 48000),
    align = channels * 3
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(36 + frames * align, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(48000, 24)
  header.writeUInt32LE(48000 * align, 28)
  header.writeUInt16LE(align, 32)
  header.writeUInt16LE(24, 34)
  header.write('data', 36)
  header.writeUInt32LE(frames * align, 40)
  const file = await open(path, 'w')
  try {
    await file.write(header)
    await file.truncate(44 + frames * align)
  } finally {
    await file.close()
  }
  return path
}

it('finds a single quiet sample in the ninth channel after a long prefix and invalidates cached positions after a source change', async () => {
  const path = await silentWav(9, 12)
  const firstFrame = 5 * 48000 + 173
  const file = await open(path, 'r+')
  try {
    await file.write(Buffer.from([1, 0, 0]), 0, 3, 44 + (firstFrame * 9 + 8) * 3)
  } finally {
    await file.close()
  }
  const original = await readFile(path)
  const metadata = await info(path)
  const response = await servePreviewAudio(path, onsetQuery(metadata.version), headers, 'null')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    position: firstFrame / 48000,
    end: (firstFrame + 1) / 48000
  })
  expect((await readFile(path)).equals(original)).toBe(true)
  const changed = await open(path, 'r+')
  try {
    await changed.write(Buffer.from([255, 255, 255]), 0, 3, 44 + 4.5 * 48000 * 9 * 3)
  } finally {
    await changed.close()
  }
  expect(
    (await servePreviewAudio(path, onsetQuery(metadata.version), headers, 'null')).status
  ).toBe(409)
  const updated = await info(path)
  const next = await servePreviewAudio(path, onsetQuery(updated.version), headers, 'null')
  expect((await next.json()).position).toBe(4.5)
})

it('reports verified EOF for wholly silent audio and rejects invalid or cancelled onset requests', async () => {
  const path = await silentWav(2, 5.25)
  const metadata = await info(path)
  const response = await servePreviewAudio(path, onsetQuery(metadata.version), headers, 'null')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ position: null, end: 5.25 })
  for (const start of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    expect(
      (await servePreviewAudio(path, onsetQuery(metadata.version, start), headers, 'null')).status
    ).toBe(400)
  }
  const missing = onsetQuery(metadata.version)
  missing.delete('start')
  expect((await servePreviewAudio(path, missing, headers, 'null')).status).toBe(400)
  const controller = new AbortController()
  const scanning = servePreviewAudio(
    path,
    onsetQuery(metadata.version, 0),
    headers,
    'null',
    controller.signal
  )
  controller.abort()
  expect((await scanning).status).toBe(408)
})

it('finds the decoded onset of compressed audio without decoding its trailing content into memory', async () => {
  const path = join(root, 'prefix.ogg')
  execFileSync(getFfmpegPath()!, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=if(lt(t\\,5.125)\\,0\\,0.25):s=48000:d=12',
    '-c:a',
    'libvorbis',
    path
  ])
  const metadata = await info(path)
  const response = await servePreviewAudio(path, onsetQuery(metadata.version), headers, 'null')
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(result.position).toBeGreaterThan(5)
  expect(result.position).toBeLessThanOrEqual(5.125)
  expect(result.end - result.position).toBeCloseTo(1 / 48000, 8)
})

it('reads a bounded window deep inside a twelve-minute WAV and leaves the source unchanged', async () => {
  const path = join(root, 'twelve minutes.wav')
  const frames = 720 * 48000
  const head = Buffer.alloc(44)
  head.write('RIFF')
  head.writeUInt32LE(36 + frames * 4, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(2, 22)
  head.writeUInt32LE(48000, 24)
  head.writeUInt32LE(192000, 28)
  head.writeUInt16LE(4, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(frames * 4, 40)
  const file = await open(path, 'w')
  try {
    await file.write(head)
    await file.truncate(44 + frames * 4)
    const sample = Buffer.alloc(4)
    sample.writeInt16LE(8192, 0)
    sample.writeInt16LE(-16384, 2)
    await file.write(sample, 0, 4, 44 + 500 * 48000 * 4)
  } finally {
    await file.close()
  }
  const before = await stat(path)
  const metadata = await info(path)
  expect(metadata.channels).toBe(2)
  expect(metadata.duration).toBeCloseTo(720)
  const response = await servePreviewAudio(path, query(metadata.version, 500), headers, 'null')
  expect(response.status).toBe(200)
  const bytes = Buffer.from(await response.arrayBuffer())
  expect(bytes.length).toBe(24 + 48000 * 2 * 4)
  expect(bytes.toString('ascii', 0, 4)).toBe('PCM1')
  expect(bytes.readFloatLE(24)).toBeCloseTo(0.25, 6)
  expect(bytes.readFloatLE(28)).toBeCloseTo(-0.5, 6)
  expect(bytes.readDoubleLE(16)).toBe(500)
  expect((await stat(path)).mtimeMs).toBe(before.mtimeMs)
})

it('preserves all eight channels, resamples bounded windows and reports the actual end', async () => {
  const path = join(root, 'eight.wav')
  execFileSync(getFfmpegPath()!, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.1|0.2|0.3|0.4|0.5|0.6|0.7|0.8:s=48000:d=1:c=7.1',
    '-c:a',
    'pcm_s24le',
    path
  ])
  const original = await readFile(path)
  const metadata = await info(path)
  const response = await servePreviewAudio(
    path,
    query(metadata.version, 0.5, 1, 44100),
    headers,
    'null'
  )
  const bytes = Buffer.from(await response.arrayBuffer())
  expect(bytes.readUInt16LE(4)).toBe(8)
  expect(bytes.readUInt16LE(6)).toBe(1)
  expect(bytes.readUInt32LE(8)).toBe(44100)
  expect(Math.abs(bytes.readUInt32LE(12) - 22050)).toBeLessThanOrEqual(1)
  for (let channel = 0; channel < 8; channel++)
    expect(bytes.readFloatLE(24 + (100 * 8 + channel) * 4)).toBeCloseTo((channel + 1) / 10, 5)
  expect((await readFile(path)).equals(original)).toBe(true)
  expect(
    (await servePreviewAudio(path, query(metadata.version, 3, 1), headers, 'null')).status
  ).toBe(200)
})

it('rejects oversized windows, stale source versions and cancelled requests', async () => {
  const path = join(root, 'audio.wav')
  execFileSync(getFfmpegPath()!, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0:s=48000:d=1',
    path
  ])
  const metadata = await info(path)
  expect(
    (await servePreviewAudio(path, query(metadata.version, 0, 720), headers, 'null')).status
  ).toBe(400)
  expect((await servePreviewAudio(path, query('wrong'), headers, 'null')).status).toBe(409)
  const controller = new AbortController()
  controller.abort()
  expect(
    (await servePreviewAudio(path, query(metadata.version), headers, 'null', controller.signal))
      .status
  ).toBe(408)
  await writeFile(path, Buffer.alloc(44))
  expect((await servePreviewAudio(path, query(metadata.version), headers, 'null')).status).not.toBe(
    200
  )
})

it('keeps overlapping resampled windows consistent across a playback boundary', async () => {
  const path = join(root, 'tone.wav')
  execFileSync(getFfmpegPath()!, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.1*sin(2*PI*5000*t):s=44100:d=8',
    '-c:a',
    'pcm_f32le',
    path
  ])
  const metadata = await info(path)
  const first = Buffer.from(
    await (
      await servePreviewAudio(path, query(metadata.version, 0, 4.04), headers, 'null')
    ).arrayBuffer()
  )
  const second = Buffer.from(
    await (
      await servePreviewAudio(path, query(metadata.version, 3.98, 4.04), headers, 'null')
    ).arrayBuffer()
  )
  let difference = 0
  for (let frame = -200; frame < 200; frame++) {
    difference = Math.max(
      difference,
      Math.abs(
        first.readFloatLE(24 + (4 * 48000 + frame) * 4) - second.readFloatLE(24 + (960 + frame) * 4)
      )
    )
  }
  expect(difference).toBeLessThan(0.00001)
})

it('decodes a bounded window from compressed local audio', async () => {
  const path = join(root, 'compressed.ogg')
  execFileSync(getFfmpegPath()!, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.1*sin(2*PI*400*t):s=48000:d=6',
    '-c:a',
    'libvorbis',
    path
  ])
  const metadata = await info(path)
  const response = await servePreviewAudio(
    path,
    query(metadata.version, 3.98, 1.04),
    headers,
    'null'
  )
  expect(response.status).toBe(200)
  const bytes = Buffer.from(await response.arrayBuffer())
  expect(bytes.readUInt32LE(12)).toBe(Math.round(1.04 * 48000))
  let maximum = 0
  for (let frame = 100; frame < 1000; frame++)
    maximum = Math.max(maximum, Math.abs(bytes.readFloatLE(24 + frame * 4)))
  expect(maximum).toBeGreaterThan(0.05)
})
