import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import * as fileSystem from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getFfmpegPath } from './export'
import { prepareProToolsTransfer, validateTransferTarget } from './proToolsTransfer'
import type { ProToolsTransferRequest } from '../shared/proTools'
import { assertMediaIdentity, readMediaIdentity } from '../../ptsl-local/media-identity.cjs'
import type { ProToolsProgressUpdate } from '../shared/proTools'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, link: vi.fn(actual.link) }
})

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

function afterProToolsSpot(original: Buffer, revision: number): Buffer {
  const chunks = [['bext', 602], ['umid', 24], ['minf', 16], ['regn', 92], ['DGDA', 8740]] as const
  const metadata = chunks.map(([id, length]) => {
    const header = Buffer.alloc(8)
    header.write(id); header.writeUInt32LE(length, 4)
    return Buffer.concat([header, Buffer.alloc(length, revision)])
  })
  const bytes = Buffer.concat([original, ...metadata])
  bytes.writeUInt32LE(bytes.length - 8, 4)
  return bytes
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

it.each([16, 24, 32] as const)('remuxes matching %i-bit WAV audio without conversion and reports actual progress', async bitDepth => {
  const fixture = await stereo()
  const sourcePath = bitDepth === 16 ? fixture.sourcePath : join(root, `source-${bitDepth}.wav`)
  if (bitDepth !== 16) execFileSync(getFfmpegPath()!, ['-v', 'error', '-i', fixture.sourcePath,
    '-c:a', bitDepth === 24 ? 'pcm_s24le' : 'pcm_f32le', sourcePath])
  const bytes = await readFile(sourcePath)
  const updates: ProToolsProgressUpdate[] = []
  const transfer = await prepareProToolsTransfer({ sourcePath, preserveHandles: true,
    profile: { sampleRate: 48000, bitDepth, channels: 'interleaved' }, spot: { timeReference: 70000, track: 'FX' },
    region: { start: 100 / 48000, end: 1000 / 48000 } }, root, undefined, { report: update => updates.push(update) })
  const manifest = JSON.parse(await readFile(join(transfer.folder, 'transfer.json'), 'utf8'))
  expect(manifest.renderMode).toBe('copy')
  expect(transfer.outputFrames).toBe(1600)
  expect(transfer.clipRegion).toEqual({ startFrame: 100, endFrame: 1000 })
  const output = wavChannels(await readFile(transfer.files[0].path))
  expect(output.get('data')!.equals(wavChannels(bytes).get('data')!)).toBe(true)
  expect(output.get('bext')!.readBigUInt64LE(338)).toBe(70000n)
  expect(updates.some(update => update.phase === 'source' && update.completed === bytes.length)).toBe(true)
  expect(updates.some(update => update.phase === 'render' && update.completed! > 0)).toBe(true)
  expect(updates.some(update => update.phase === 'publish')).toBe(true)
})

it('falls back safely when the original WAV data bounds are beyond the bounded header read', async () => {
  const { sourcePath, bytes } = await stereo()
  const metadata = Buffer.alloc(32768 + 8)
  metadata.write('JUNK'); metadata.writeUInt32LE(32768, 4)
  const input = Buffer.concat([bytes.subarray(0, 36), metadata, bytes.subarray(36)])
  input.writeUInt32LE(input.length - 8, 4)
  await writeFile(sourcePath, input)
  const transfer = await prepareProToolsTransfer({ sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }, root)
  expect(transfer.outputFrames).toBe(1600)
  expect(JSON.parse(await readFile(join(transfer.folder, 'transfer.json'), 'utf8')).renderMode).toBe('convert')
  expect(wavChannels(await readFile(transfer.files[0].path)).get('data')!.equals(wavChannels(bytes).get('data')!)).toBe(true)
})

it.each(['source', 'render', 'publish'] as const)('cancels during %s and removes all uncommitted session media', async phase => {
  const { sourcePath, bytes } = await stereo()
  const controller = new AbortController()
  await expect(prepareProToolsTransfer({ sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 44100, bitDepth: 24, channels: 'interleaved' } }, root, undefined,
  { signal: controller.signal, report: update => {
    if (update.phase === phase && update.completed! > 0) controller.abort()
  } })).rejects.toMatchObject({ name: 'AbortError' })
  expect(await readdir(root)).toEqual([basename(sourcePath)])
  expect((await readFile(sourcePath)).equals(bytes)).toBe(true)
})

it('cancels streamed publication when hard links are unavailable and removes the partial destination', async () => {
  const { sourcePath, bytes } = await stereo()
  const controller = new AbortController()
  const originalLink = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).link
  vi.mocked(fileSystem.link).mockRejectedValue(Object.assign(new Error('No hard links'), { code: 'ENOTSUP' }))
  try {
    await expect(prepareProToolsTransfer({ sourcePath, region: null,
      profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }, root, undefined,
    { signal: controller.signal, report: update => {
      if (update.phase === 'publish' && update.message.startsWith('Saving') && update.completed! > 0) controller.abort()
    } })).rejects.toMatchObject({ name: 'AbortError' })
    expect(await readdir(root)).toEqual([basename(sourcePath)])
    expect((await readFile(sourcePath)).equals(bytes)).toBe(true)
  } finally { vi.mocked(fileSystem.link).mockImplementation(originalLink) }
})

it('shares verified stereo media between concurrent sends and keeps separate hidden transfer records', async () => {
  const { sourcePath } = await stereo()
  const destination = join(root, 'Audio Files')
  await fileSystem.mkdir(destination)
  const request: ProToolsTransferRequest = { sourcePath,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' }, region: null, preserveHandles: true }
  const [a, b] = await Promise.all([
    prepareProToolsTransfer(request, destination), prepareProToolsTransfer(request, destination)
  ])
  const paths = [...a.files, ...b.files].map(file => file.path)
  expect(new Set(paths).size).toBe(2)
  expect(b.files).toEqual(a.files)
  expect(b.folder).not.toBe(a.folder)
  for (const path of paths) expect(dirname(path)).toBe(destination)
  expect(a.files[0].path).toMatch(/\.L\.wav$/)
  expect(a.files[1].path).toMatch(/\.R\.wav$/)
  expect(basename(a.folder)).toMatch(/^\.slip-sound-/)
  expect(await readdir(a.folder)).toEqual(['transfer.json'])
  expect((await readdir(destination)).filter(name => name.endsWith('.wav'))).toHaveLength(2)
  for (const file of [...a.files, ...b.files]) expect(await readMediaIdentity(file.path)).toEqual({ bytes: file.bytes, sha256: file.sha256 })
})

it.each([2, 6])('retains one logical UID and reuses both representations when alternating %i-channel and mono tracks', async channels => {
  const fixture = await stereo()
  const sourcePath = channels === 2 ? fixture.sourcePath : join(root, 'surround fixture.wav')
  if (channels !== 2) execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.1|0.2|0.3|0.4|0.5|0.6:s=48000:d=0.05:c=5.1', '-c:a', 'pcm_s16le', sourcePath])
  const original = await readFile(sourcePath)
  const destination = join(root, 'Audio Files')
  await fileSystem.mkdir(destination)
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const interleaved = await prepareProToolsTransfer(request, destination)
  const split = await prepareProToolsTransfer({ ...request,
    profile: { ...request.profile, channels: 'split-mono' } }, destination)
  const uid = (path: string): string | undefined =>
    basename(path).match(/_([a-f0-9]{12})(?:\.[LR]|_CH\d{2})?\.wav$/)?.[1]
  const base = uid(interleaved.files[0].path)
  expect(base).toMatch(/^[a-f0-9]{12}$/)
  expect(split.files).toHaveLength(channels)
  expect(split.files.map(file => uid(file.path))).toEqual(Array(channels).fill(base))
  validateTransferTarget(interleaved, channels)
  validateTransferTarget(split, 1)
  const whole = wavChannels(await readFile(interleaved.files[0].path)).get('data')!
  for (const [channel, file] of split.files.entries()) {
    const discrete = wavChannels(await readFile(file.path)).get('data')!
    for (let frame = 0; frame < split.outputFrames; frame += 37)
      expect(discrete.readInt16LE(frame * 2)).toBe(whole.readInt16LE((frame * channels + channel) * 2))
  }
  for (const layout of ['interleaved', 'split-mono', 'interleaved', 'split-mono'] as const) {
    const updates: ProToolsProgressUpdate[] = []
    const repeated = await prepareProToolsTransfer({ ...request,
      profile: { ...request.profile, channels: layout } }, destination, undefined,
      { report: update => updates.push(update) })
    expect(repeated.files).toEqual(layout === 'interleaved' ? interleaved.files : split.files)
    expect(updates.some(update => update.phase === 'render')).toBe(false)
  }
  expect((await readdir(destination)).filter(name => name.endsWith('.wav'))).toHaveLength(channels + 1)
  expect(await readFile(sourcePath)).toEqual(original)
}, 15000)

it('preserves the previous interleaved UID when a mono target is the first destination', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' } }
  const sourceIdentity = await readMediaIdentity(sourcePath)
  const legacyInterleavedKey = createHash('sha256').update(JSON.stringify({
    version: 'protools-media-v1', sourceIdentity, sampleRate: 48000, bitDepth: 16,
    channels: 2, split: false, mono: false, playbackRate: 48000, trim: null, timeReference: null
  })).digest('hex')
  const split = await prepareProToolsTransfer(request, root)
  expect(basename(split.files[0].path)).toContain(`_${legacyInterleavedKey.slice(0, 12)}.L.wav`)
  const interleaved = await prepareProToolsTransfer({ ...request,
    profile: { ...request.profile, channels: 'interleaved' } }, root)
  expect(basename(interleaved.files[0].path)).toContain(`_${legacyInterleavedKey.slice(0, 12)}.wav`)
  const splitManifest = JSON.parse(await readFile(join(split.folder, 'transfer.json'), 'utf8'))
  const interleavedManifest = JSON.parse(await readFile(join(interleaved.folder, 'transfer.json'), 'utf8'))
  expect(splitManifest.mediaKey).toBe(interleavedManifest.mediaKey)
  expect(splitManifest.profile.channels).toBe('split-mono')
  expect(interleavedManifest.profile.channels).toBe('interleaved')
})

it('reuses both stereo representations after Pro Tools appends and rewrites import metadata on every Spot', async () => {
  const { sourcePath, bytes } = await stereo()
  const destination = join(root, 'Audio Files')
  await fileSystem.mkdir(destination)
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' } }
  const interleaved = await prepareProToolsTransfer(request, destination)
  const split = await prepareProToolsTransfer({ ...request,
    profile: { ...request.profile, channels: 'split-mono' } }, destination)
  const clean = new Map<string, Buffer>()
  for (const file of [...interleaved.files, ...split.files]) clean.set(file.path, await readFile(file.path))
  for (const revision of [1, 2, 3]) {
    for (const [path, original] of clean) await writeFile(path, afterProToolsSpot(original, revision))
    for (const layout of ['interleaved', 'split-mono'] as const) {
      const updates: ProToolsProgressUpdate[] = []
      const repeated = await prepareProToolsTransfer({ ...request,
        region: { start: revision * 100 / 48000, end: (revision * 100 + 800) / 48000 },
        profile: { ...request.profile, channels: layout } }, destination, undefined,
        { report: update => updates.push(update) })
      const previous = layout === 'interleaved' ? interleaved : split
      expect(repeated.files.map(file => file.path)).toEqual(previous.files.map(file => file.path))
      expect(updates.some(update => update.phase === 'render')).toBe(false)
      expect(repeated.clipRegion).toEqual({ startFrame: revision * 100, endFrame: revision * 100 + 800 })
      for (const [index, file] of repeated.files.entries()) {
        expect(file.bytes).toBeGreaterThan(previous.files[index].bytes)
        expect(file.sha256).not.toBe(previous.files[index].sha256)
        await expect(assertMediaIdentity(file.path, file)).resolves.toEqual(await readMediaIdentity(file.path))
      }
    }
  }
  expect((await readdir(destination)).filter(name => name.endsWith('.wav'))).toHaveLength(3)
  expect(await readFile(sourcePath)).toEqual(bytes)
})

it('reuses imported media after restart using a fresh render as proof and current fingerprints for handoff', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  await writeFile(first.files[0].path, afterProToolsSpot(await readFile(first.files[0].path), 1))
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const second = await restarted.prepareProToolsTransfer(request, root)
  expect(second.files[0].path).toBe(first.files[0].path)
  await expect(assertMediaIdentity(second.files[0].path, second.files[0])).resolves.toBeDefined()
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(2)
})

it('still creates a safe new copy if a PCM sample changes beneath Pro Tools metadata', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const original = await readFile(first.files[0].path)
  const changed = afterProToolsSpot(original, 1)
  changed[original.length - 1] ^= 1
  await writeFile(first.files[0].path, changed)
  const second = await prepareProToolsTransfer(request, root)
  expect(second.files[0].path).not.toBe(first.files[0].path)
  expect(await readFile(first.files[0].path)).toEqual(changed)
  expect(await readFile(second.files[0].path)).toEqual(original)
})

it('refuses a prepared WAV whose content changed without changing its filename or length', async () => {
  const { sourcePath } = await stereo()
  const transfer = await prepareProToolsTransfer({ sourcePath,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' }, region: null }, root)
  expect(transfer.sourceIdentity).toEqual(await readMediaIdentity(sourcePath))
  const bytes = await readFile(transfer.files[0].path)
  bytes[bytes.length - 1] ^= 1
  await writeFile(transfer.files[0].path, bytes)
  expect(bytes.length).toBe(transfer.files[0].bytes)
  await expect(assertMediaIdentity(transfer.files[0].path, transfer.files[0])).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
})

it.each([
  { varispeed: undefined, sumToMono: undefined },
  { varispeed: 0.5, sumToMono: false },
  { varispeed: 1, sumToMono: true }
])('reuses identical verified media without rendering again: %j', async effects => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, ...effects, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const updates: ProToolsProgressUpdate[] = []
  const second = await prepareProToolsTransfer({ ...request, varispeed: effects.varispeed ?? 1,
    sumToMono: effects.sumToMono ?? false }, root, undefined, { report: update => updates.push(update) })
  expect(second.files).toEqual(first.files)
  expect(second.folder).not.toBe(first.folder)
  expect(updates.some(update => update.phase === 'render')).toBe(false)
  expect(updates.some(update => update.message.startsWith('Checking reusable'))).toBe(true)
  expect(updates.some(update => update.phase === 'publish' && update.completed === first.files[0].bytes)).toBe(true)
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(2)
})

it('reuses full handles for another source region and records the new clip bounds separately', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true,
    region: { start: 100 / 48000, end: 800 / 48000 },
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const second = await prepareProToolsTransfer({ ...request,
    region: { start: 900 / 48000, end: 1400 / 48000 } }, root)
  expect(second.files).toEqual(first.files)
  expect(second.outputFrames).toBe(1600)
  expect(first.clipRegion).toEqual({ startFrame: 100, endFrame: 800 })
  expect(second.clipRegion).toEqual({ startFrame: 900, endFrame: 1400 })
  expect(JSON.parse(await readFile(join(first.folder, 'transfer.json'), 'utf8')).clipRegion).toEqual(first.clipRegion)
  expect(JSON.parse(await readFile(join(second.folder, 'transfer.json'), 'utf8')).clipRegion).toEqual(second.clipRegion)
})

it.each([
  { varispeed: 0.5 },
  { sumToMono: true },
  { profile: { sampleRate: 44100, bitDepth: 16, channels: 'interleaved' } },
  { profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' } },
  { profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' } },
  { preserveHandles: false, region: { start: 100 / 48000, end: 800 / 48000 } },
  { spot: { timeReference: 12345, track: 'FX' } }
] as Partial<ProToolsTransferRequest>[])('does not share media when output processing changes: %j', async changes => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const original = await readFile(first.files[0].path)
  const second = await prepareProToolsTransfer({ ...request, ...changes }, root)
  expect(second.files.every(file => file.path !== first.files[0].path)).toBe(true)
  expect(await readFile(first.files[0].path)).toEqual(original)
})

it('keeps the media UID stable across restart and verifies existing WAVs without trusting disk manifests', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  await writeFile(join(first.folder, 'transfer.json'), 'untrusted or corrupt manifest')
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const updates: ProToolsProgressUpdate[] = []
  const second = await restarted.prepareProToolsTransfer(request, root, undefined,
    { report: update => updates.push(update) })
  expect(second.files).toEqual(first.files)
  expect(updates.some(update => update.phase === 'render')).toBe(true)
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(2)
})

it('uses a fresh copy when session media changes at the same path and length, preserving the occupied file', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const changed = await readFile(first.files[0].path)
  changed[changed.length - 1] ^= 1
  await writeFile(first.files[0].path, changed)
  const second = await prepareProToolsTransfer(request, root)
  expect(second.files[0].path).not.toBe(first.files[0].path)
  expect(await readFile(first.files[0].path)).toEqual(changed)
  expect(second.files[0].sha256).toBe(first.files[0].sha256)
  const third = await prepareProToolsTransfer(request, root)
  expect(third.files).toEqual(second.files)
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(3)
})

it('rebuilds missing session media with the same UID and leaves previous transfer records intact', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  await fileSystem.unlink(first.files[0].path)
  const second = await prepareProToolsTransfer(request, root)
  expect(second.files).toEqual(first.files)
  await expect(readMediaIdentity(second.files[0].path)).resolves.toEqual({ bytes: first.files[0].bytes, sha256: first.files[0].sha256 })
  expect(await readdir(first.folder)).toEqual(['transfer.json'])
})

it('keeps reusable media inside the current session rather than referencing another session folder', async () => {
  const { sourcePath } = await stereo()
  const a = join(root, 'Session A'), b = join(root, 'Session B')
  await fileSystem.mkdir(a)
  await fileSystem.mkdir(b)
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, a)
  const second = await prepareProToolsTransfer(request, b)
  expect(basename(second.files[0].path)).toBe(basename(first.files[0].path))
  expect(dirname(second.files[0].path)).toBe(b)
  await expect(assertMediaIdentity(first.files[0].path, first.files[0])).resolves.toBeDefined()
  await expect(assertMediaIdentity(second.files[0].path, second.files[0])).resolves.toBeDefined()
})

it('does not confuse same-name same-size source edits and reuses the original media if exact source bytes return', async () => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const originalOutput = await readFile(first.files[0].path)
  const changed = Buffer.from(bytes)
  changed[changed.length - 1] ^= 1
  await writeFile(sourcePath, changed)
  const second = await prepareProToolsTransfer(request, root)
  expect(second.files[0].path).not.toBe(first.files[0].path)
  expect(second.files[0].sha256).not.toBe(first.files[0].sha256)
  expect(await readFile(first.files[0].path)).toEqual(originalOutput)
  await writeFile(sourcePath, bytes)
  const third = await prepareProToolsTransfer(request, root)
  expect(third.files).toEqual(first.files)
})

it('never deletes reused media when a repeat transfer is cancelled during full identity verification', async () => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' } }
  const first = await prepareProToolsTransfer(request, root)
  const before = (await readdir(root)).sort()
  const controller = new AbortController()
  await expect(prepareProToolsTransfer(request, root, undefined, { signal: controller.signal,
    report: update => { if (update.phase === 'publish' && update.completed! > 0) controller.abort() }
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect((await readdir(root)).sort()).toEqual(before)
  for (const file of first.files) await expect(assertMediaIdentity(file.path, file)).resolves.toBeDefined()
  expect(await readFile(sourcePath)).toEqual(bytes)
})

it('allows a queued send to succeed after cancelling its predecessor without reusing uncommitted media', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const controller = new AbortController()
  const tasks = await Promise.allSettled([
    prepareProToolsTransfer(request, root, undefined, { signal: controller.signal,
      report: update => { if (update.phase === 'publish' && update.completed! > 0) controller.abort() } }),
    prepareProToolsTransfer(request, root)
  ])
  expect(tasks[0].status).toBe('rejected')
  expect(tasks[1].status).toBe('fulfilled')
  if (tasks[1].status !== 'fulfilled') throw tasks[1].reason
  await expect(assertMediaIdentity(tasks[1].value.files[0].path, tasks[1].value.files[0])).resolves.toBeDefined()
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(2)
  expect((await readdir(root)).filter(name => name.startsWith('.slip-transfer-'))).toEqual([])
})

it('does not regenerate a transfer from different media at the original source path', async () => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' }, region: null }
  const transfer = await prepareProToolsTransfer(request, root)
  bytes[bytes.length - 1] ^= 1
  await writeFile(sourcePath, bytes)
  const before = (await readdir(root)).sort()
  await expect(prepareProToolsTransfer(request, root, transfer.sourceIdentity)).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
  expect((await readdir(root)).sort()).toEqual(before)
})

it('streams session media safely when the destination cannot create hard links', async () => {
  const { sourcePath } = await stereo()
  const originalLink = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).link
  const unsupported = vi.mocked(fileSystem.link).mockRejectedValue(Object.assign(new Error('Unsupported link'), { code: 'ENOTSUP' }))
  try {
    const transfer = await prepareProToolsTransfer({ sourcePath,
      profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' }, region: null }, root)
    expect(transfer.outputFrames).toBe(1600)
    expect(wavChannels(await readFile(transfer.files[0].path)).get('data')).toEqual(wavChannels(await readFile(sourcePath)).get('data'))
  } finally { unsupported.mockReset().mockImplementation(originalLink) }
})

it('rolls back its own partially published channels without overwriting an existing file', async () => {
  const { sourcePath } = await stereo()
  const originalLink = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).link
  let collision = ''
  let first = ''
  const publication = vi.mocked(fileSystem.link)
    .mockImplementationOnce(async (source, target) => { first = String(target); await originalLink(source, target) })
    .mockImplementationOnce(async (_source, target) => {
      collision = String(target)
      await writeFile(target, 'existing user media', { flag: 'wx' })
      throw Object.assign(new Error('Existing file'), { code: 'EEXIST' })
    })
    .mockRejectedValueOnce(Object.assign(new Error('Disk publication failed'), { code: 'EIO' }))
  try {
    await expect(prepareProToolsTransfer({ sourcePath,
      profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' }, region: null }, root)).rejects.toThrow('Disk publication failed')
    expect(await readFile(collision, 'utf8')).toBe('existing user media')
    await expect(fileSystem.stat(first)).rejects.toThrow()
    expect((await readdir(root)).sort()).toEqual([basename(sourcePath), basename(collision)].sort())
  } finally { publication.mockReset().mockImplementation(originalLink) }
})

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
  expect(manifest.schema).toBe(2)
  expect(manifest.files[0].path).toBe('../' + basename(transfer.files[0].path))
  expect(dirname(transfer.files[0].path)).toBe(root)
  expect(await readdir(transfer.folder)).toEqual(['transfer.json'])
}, 15000)

it('prepares stereo as .L then .R for a mono target without changing channel levels', async () => {
  const { sourcePath, bytes } = await stereo()
  const split = await prepareProToolsTransfer({ sourcePath,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' },
    region: { start: 137 / 48000, end: 651 / 48000 },
    spot: { timeReference: 123456, track: 'Mono' }
  }, root)
  expect(split.outputFrames).toBe(514)
  expect(split.files.map(file => file.channels)).toEqual([1, 1])
  expect(split.files[0].path).toMatch(/\.L\.wav$/)
  expect(split.files[1].path).toMatch(/\.R\.wav$/)
  for (const [ch, file] of split.files.entries()) {
    const chunks = wavChannels(await readFile(file.path))
    expect(chunks.get('bext')!.readBigUInt64LE(338)).toBe(123456n)
    const data = chunks.get('data')!
    const original = wavChannels(bytes).get('data')!
    for (let i = 0; i < split.outputFrames; i++) {
      expect(data.readInt16LE(i * 2)).toBe(original.readInt16LE((i + 137) * 4 + ch * 2))
    }
  }
  expect(() => validateTransferTarget(split, 1)).not.toThrow()
  expect(() => validateTransferTarget(split, 6)).toThrow('layout')
  expect(await readFile(sourcePath)).toEqual(bytes)
}, 15000)

it.each([
  { layout: 'interleaved', target: 2, sumToMono: false },
  { layout: 'split-mono', target: 1, sumToMono: false },
  { layout: 'interleaved', target: 1, sumToMono: true }
] as const)('preserves full media and source-region handles after varispeed: %j', async options => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath,
    profile: { sampleRate: 48000, bitDepth: 32, channels: options.layout },
    region: { start: 137 / 48000, end: 651 / 48000 }, varispeed: 0.5,
    preserveHandles: true, sumToMono: options.sumToMono, spot: { timeReference: 123456, track: 'Fill' }
  }
  const transfer = await prepareProToolsTransfer(request, root)
  expect(transfer.outputFrames).toBe(3200)
  expect(transfer.clipRegion).toEqual({ startFrame: 274, endFrame: 1302 })
  const original = await Promise.all(transfer.files.map(file => readFile(file.path)))
  const adapted = transfer
  validateTransferTarget(adapted, options.target)
  expect(adapted.outputFrames).toBe(3200)
  expect(adapted.clipRegion).toEqual(transfer.clipRegion)
  const reference = await prepareProToolsTransfer({ ...request, region: null,
    profile: { ...request.profile, channels: options.target === 1 && !options.sumToMono ? 'split-mono' : options.layout } }, root)
  expect(adapted.files).toHaveLength(reference.files.length)
  for (const [i, file] of adapted.files.entries()) {
    const chunks = wavChannels(await readFile(file.path))
    expect(chunks.get('bext')!.readBigUInt64LE(338)).toBe(123456n)
    const data = chunks.get('data')!
    expect(data.length).toBe(3200 * file.channels * 4)
    expect(data).toEqual(wavChannels(await readFile(reference.files[i].path)).get('data'))
  }
  for (const [i, file] of transfer.files.entries()) expect(await readFile(file.path)).toEqual(original[i])
  expect(await readFile(sourcePath)).toEqual(bytes)
  const manifest = JSON.parse(await readFile(join(adapted.folder, 'transfer.json'), 'utf8'))
  expect(manifest.clipRegion).toEqual({ startFrame: 274, endFrame: 1302 })
}, 15000)

it('keeps the entire processed file for a whole-file Spot', async () => {
  const { sourcePath } = await stereo()
  const transfer = await prepareProToolsTransfer({ sourcePath,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' },
    region: null, varispeed: 0.5, preserveHandles: true }, root)
  expect(transfer.outputFrames).toBe(3200)
  expect(transfer.clipRegion).toEqual({ startFrame: 0, endFrame: 3200 })
})

it('rejects a region outside the complete source without publishing a bundle', async () => {
  const { sourcePath } = await stereo()
  const before = (await readdir(root)).sort()
  await expect(prepareProToolsTransfer({ sourcePath,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' },
    region: { start: 0.01, end: 4 }, preserveHandles: true }, root)).rejects.toThrow('source region')
  expect((await readdir(root)).sort()).toEqual(before)
})

it.each([3, 8])('prepares %s-channel audio as split mono for a mono track in source order at unity gain', async channels => {
  const sourcePath = join(root, 'poly.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    `aevalsrc=${Array.from({ length: channels }, (_, i) => 0.05 * (i + 1)).join('|')}:s=48000:d=0.1`,
    '-c:a', 'pcm_f32le', sourcePath])
  const transfer = await prepareProToolsTransfer({ sourcePath,
    profile: { sampleRate: 48000, bitDepth: 32, channels: 'split-mono' }, region: null }, root)
  const split = transfer
  validateTransferTarget(split, 1)
  expect(split.files).toHaveLength(channels)
  expect(split.outputFrames).toBe(4800)
  for (const [ch, file] of split.files.entries()) {
    expect(file.path).toContain(`_CH${String(ch + 1).padStart(2, '0')}.wav`)
    expect(file.channels).toBe(1)
    const data = wavChannels(await readFile(file.path)).get('data')!
    expect(data.readFloatLE(100 * 4)).toBeCloseTo(0.05 * (ch + 1), 6)
  }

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

it.each(['interleaved', 'split-mono'] as const)('sums eight channels to a single BWF for a %s profile', async channels => {
  const sourcePath = join(root, 'eight mono source.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.1|0.2|0.3|0.4|0.5|0.6|0.7|0.8:s=48000:d=1:c=7.1',
    '-c:a', 'pcm_f32le', sourcePath])
  const original = await readFile(sourcePath)
  const transfer = await prepareProToolsTransfer({ sourcePath,
    profile: { sampleRate: 44100, bitDepth: 24, channels },
    region: { start: 0.25, end: 0.75 }, varispeed: 0.5, sumToMono: true,
    spot: { timeReference: 12345678, track: 'Mono FX' }
  }, root)
  expect(transfer.sourceChannels).toBe(8)
  expect(transfer.outputFrames).toBe(44100)
  expect(transfer.files).toHaveLength(1)
  expect(transfer.files[0]).toMatchObject({ channels: 1, channelMask: 4 })
  expect(transfer.files[0].path).toMatch(/__mono_[a-f0-9]{12}\.wav$/)
  const chunks = wavChannels(await readFile(transfer.files[0].path))
  expect(chunks.get('bext')!.readBigUInt64LE(338)).toBe(12345678n)
  const data = chunks.get('data')!
  for (let frame = 100; frame < 44000; frame += 47) {
    expect(data.readIntLE(frame * 3, 3) / 8388608).toBeCloseTo(0.45, 5)
  }
  expect((await readFile(sourcePath)).equals(original)).toBe(true)
  const manifest = JSON.parse(await readFile(join(transfer.folder, 'transfer.json'), 'utf8'))
  expect(manifest.sumToMono).toBe(true)
}, 15000)

it.each([0.01, 0.5, 1.333, 2])('bakes varispeed %sx into a region while preserving BWF placement and source channels', async rate => {
  const sourcePath = join(root, 'two tones.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.2*sin(2*PI*200*t)|0.2*sin(2*PI*5000*t):s=48000:d=1:c=stereo',
    '-c:a', 'pcm_s24le', sourcePath])
  const bytes = await readFile(sourcePath)
  const transfer = await prepareProToolsTransfer({
    sourcePath, profile: { sampleRate: 44100, bitDepth: 32, channels: 'interleaved' },
    region: { start: 0.25, end: 0.75 }, varispeed: rate,
    spot: { timeReference: 12345678, track: 'FX 1' }
  }, root)
  expect(transfer).toMatchObject({ startSample: 12000, endSample: 36000 })
  expect(Math.abs(transfer.outputFrames - 24000 * 44100 / Math.round(48000 * rate))).toBeLessThanOrEqual(1)
  expect(transfer.files[0]).toMatchObject({ channels: 2, channelMask: 3 })
  expect(transfer.files[0].path).toContain('__vs')
  const chunks = wavChannels(await readFile(transfer.files[0].path))
  expect(chunks.get('bext')!.readBigUInt64LE(338)).toBe(12345678n)
  const data = chunks.get('data')!
  const frames = data.length / 8
  for (let ch = 0; ch < 2; ch++) {
    let crossings = 0
    for (let i = 1; i < frames; i++) {
      if (data.readFloatLE((i - 1) * 8 + ch * 4) < 0 && data.readFloatLE(i * 8 + ch * 4) >= 0) crossings++
    }
    const frequency = crossings * 44100 / frames
    expect(Math.abs(frequency - [200, 5000][ch] * rate)).toBeLessThan(5)
  }
  expect(await readFile(sourcePath)).toEqual(bytes)
}, 15000)
