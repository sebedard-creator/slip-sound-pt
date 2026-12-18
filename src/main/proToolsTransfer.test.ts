import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as fileSystem from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getFfmpegPath } from './export'
import * as audioExport from './export'
import { prepareProToolsTransfer, validateProToolsTransfer, validateTransferTarget } from './proToolsTransfer'
import type { ProToolsTransfer, ProToolsTransferRequest } from '../shared/proTools'
import { ProToolsTransferRegistry, TRANSFER_REGISTRY, type TransferMetadata } from './proToolsTransferRegistry'
import { assertMediaIdentity, readMediaIdentity } from '../../ptsl-local/media-identity.cjs'
import type { ProToolsProgressUpdate } from '../shared/proTools'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, link: vi.fn(actual.link) }
})

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'slip-protools-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function transferRecord(transfer: ProToolsTransfer): Omit<ProToolsTransfer, 'id' | 'folder'> &
  Omit<TransferMetadata, 'renderedIdentities'> {
  const db = new DatabaseSync(join(transfer.folder, TRANSFER_REGISTRY), { readOnly: true })
  try {
    const row = db.prepare(`SELECT t.details AS transfer, m.details AS media FROM transfers t
      JOIN media m ON m.id=t.media_id WHERE t.id=?`).get(transfer.id)!
    return { ...JSON.parse(row.media as string), ...JSON.parse(row.transfer as string) }
  } finally { db.close() }
}

async function sessionFiles(): Promise<string[]> {
  // A failed preparation may leave an empty registry, never unpublished WAVs or transfers.
  const names = await readdir(root)
  if (names.includes('.slip-sound')) {
    const entries = await readdir(join(root, '.slip-sound'))
    expect(entries.every(name => name === TRANSFER_REGISTRY)).toBe(true)
    if (entries.includes(TRANSFER_REGISTRY)) {
      const db = new DatabaseSync(join(root, '.slip-sound', TRANSFER_REGISTRY), { readOnly: true })
      try { expect(db.prepare('SELECT count(*) AS n FROM transfers').get()!.n).toBe(0) }
      finally { db.close() }
    }
  }
  return names.filter(name => name !== '.slip-sound')
}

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

it.each(['interleaved', 'split-mono'] as const)('cleans spotting filenames without changing source audio or UIDs and reuses them after restart (%s)', async channels => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    naming: { description: 'Porte éèïà @#()%%*!?', category: 'Foley?!', library: 'Québec', source: 'Réc01' },
    profile: { sampleRate: 48000, bitDepth: 16, channels } }
  const original = await prepareProToolsTransfer(request, root)
  const cleaned = await prepareProToolsTransfer({ ...request, asciiFilenames: true }, root)
  for (const [index, file] of cleaned.files.entries()) {
    expect(basename(file.path)).toMatch(/^Porte eeia_Foley_Quebec_Rec01_[a-f0-9]{12}(?:\.[LR])?\.wav$/)
    expect(file.path).not.toBe(original.files[index].path)
    expect(file.sha256).toBe(original.files[index].sha256)
    const uid = (path: string): string => basename(path).match(/_([a-f0-9]{12})(?:\.[LR])?\.wav$/)![1]
    expect(uid(file.path)).toBe(uid(original.files[index].path))
  }
  const published = (await readdir(root)).sort()
  const repeated = await prepareProToolsTransfer({ ...request, asciiFilenames: true }, root)
  expect(repeated.files).toEqual(cleaned.files)
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const resumed = await restarted.prepareProToolsTransfer({ ...request, asciiFilenames: true }, root)
  expect(resumed.files).toEqual(cleaned.files)
  expect((await readdir(root)).sort()).toEqual(published)
  const restored = await restarted.prepareProToolsTransfer(request, root)
  expect(restored.files).toEqual(original.files)
  expect(await readFile(sourcePath)).toEqual(bytes)
})

it('rejects an invalid backend filename preference before preparing media', () => {
  expect(() => validateProToolsTransfer({ sourcePath: join(root, 'sound.wav'), region: null,
    asciiFilenames: 'true' as unknown as boolean,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } })).toThrow('simplify')
})

it('changes Sync Point placement without changing rendered media identity or registry records', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  for (const sample of [0, 400, 800]) {
    const next = await prepareProToolsTransfer({ ...request, syncPoint: { sample, sampleRate: 48000 } }, root)
    expect(next.syncOffsetFrames).toBe(sample)
    expect(next.files).toEqual(first.files)
    expect(transferRecord(next)).not.toHaveProperty('syncOffsetFrames')
  }
  const plain = await prepareProToolsTransfer(request, root)
  expect(plain.syncOffsetFrames).toBeUndefined()
  expect(plain.files).toEqual(first.files)
})

it.each([true, false])('maps the saved point through resampling and varispeed with handles=%s', async preserveHandles => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles, varispeed: .5,
    region: { start: 200 / 48000, end: 1200 / 48000 }, syncPoint: { sample: 600, sampleRate: 48000 },
    profile: { sampleRate: 96000, bitDepth: 24, channels: 'interleaved' } }
  const transfer = await prepareProToolsTransfer(request, root)
  expect(transfer.syncOffsetFrames).toBe(1600)
  expect(transfer.clipRegion).toEqual(preserveHandles ? { startFrame: 800, endFrame: 4800 } : undefined)
})

it('rejects a point outside the SS selection before publishing any session media', async () => {
  const { sourcePath } = await stereo()
  await expect(prepareProToolsTransfer({ sourcePath, preserveHandles: true,
    region: { start: 200 / 48000, end: 1200 / 48000 }, syncPoint: { sample: 100, sampleRate: 48000 },
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }, root)).rejects.toThrow('outside the selected audio')
  expect(await sessionFiles()).toEqual(['stereo fixture.wav'])
})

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
  const manifest = transferRecord(transfer)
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
  expect(transferRecord(transfer).renderMode).toBe('convert')
  expect(wavChannels(await readFile(transfer.files[0].path)).get('data')!.equals(wavChannels(bytes).get('data')!)).toBe(true)
})

it.each([16, 24, 32] as const)('reuses a verified %i-bit WAV without launching FFmpeg for probing or rendering', async bitDepth => {
  const fixture = await stereo()
  const sourcePath = bitDepth === 16 ? fixture.sourcePath : join(root, `source-${bitDepth}.wav`)
  if (bitDepth !== 16) execFileSync(getFfmpegPath()!, ['-v', 'error', '-i', fixture.sourcePath,
    '-c:a', bitDepth === 24 ? 'pcm_s24le' : 'pcm_f32le', sourcePath])
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const decoder = vi.spyOn(audioExport, 'getFfmpegPath').mockReturnValue(join(root, 'nonexistent-ffmpeg'))
  try {
    const second = await prepareProToolsTransfer(request, root)
    expect(second.files).toEqual(first.files)
    expect(second.sourceIdentity).toEqual(first.sourceIdentity)
    expect(second.outputFrames).toBe(1600)
    expect(transferRecord(second).renderMode).toBe('copy')
  } finally { decoder.mockRestore() }
})

it('retains decoder probing for compressed WAV audio', async () => {
  const { bytes } = await stereo()
  const compressed = join(root, 'compressed.wav')
  // The minimal Mac build decodes mu-law but intentionally includes no mu-law encoder.
  const encoded = Buffer.alloc(44 + 1600 * 2, 0xff)
  bytes.copy(encoded, 0, 0, 44)
  encoded.writeUInt32LE(encoded.length - 8, 4)
  encoded.writeUInt16LE(7, 20)
  encoded.writeUInt32LE(96000, 28)
  encoded.writeUInt16LE(2, 32)
  encoded.writeUInt16LE(8, 34)
  encoded.writeUInt32LE(3200, 40)
  for (let frame = 0; frame < 1600; frame++) encoded[44 + frame * 2] = 0x80
  await writeFile(compressed, encoded)
  const transfer = await prepareProToolsTransfer({ sourcePath: compressed, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }, root)
  expect(transferRecord(transfer).renderMode).toBe('convert')
  expect(transfer.outputFrames).toBe(1600)
  expect(transfer.sourceChannels).toBe(2)
  const samples = wavChannels(await readFile(transfer.files[0].path)).get('data')!
  expect(samples.readInt16LE(0)).toBe(32124)
  expect(samples.readInt16LE(2)).toBe(0)
})

it.each([2, 6])('reuses validated %i-channel split sources without a decoder probe', async channels => {
  const { bytes } = await stereo()
  const labels = ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'].slice(0, channels)
  for (const [index, label] of labels.entries()) {
    const mono = Buffer.alloc(44 + 1600 * 2)
    bytes.copy(mono, 0, 0, 44)
    mono.writeUInt32LE(mono.length - 8, 4)
    mono.writeUInt16LE(1, 22)
    mono.writeUInt32LE(96000, 28)
    mono.writeUInt16LE(2, 32)
    mono.writeUInt32LE(3200, 40)
    for (let frame = 0; frame < 1600; frame++) mono.writeInt16LE(frame + index * 100, 44 + frame * 2)
    await writeFile(join(root, `split.${label}.wav`), mono)
  }
  const request: ProToolsTransferRequest = { sourcePath: join(root, 'split.L.wav'), preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const output = wavChannels(await readFile(first.files[0].path)).get('data')!
  for (let channel = 0; channel < channels; channel++)
    expect(output.readInt16LE((500 * channels + channel) * 2)).toBe(500 + channel * 100)
  const decoder = vi.spyOn(audioExport, 'getFfmpegPath').mockReturnValue(join(root, 'nonexistent-ffmpeg'))
  try {
    const repeated = await prepareProToolsTransfer(request, root)
    expect(repeated.files).toEqual(first.files)
    expect(repeated.sourceChannels).toBe(channels)
    expect(repeated.outputFrames).toBe(1600)
  } finally { decoder.mockRestore() }
})

it.each(['source', 'render', 'publish'] as const)('cancels during %s and removes all uncommitted session media', async phase => {
  const { sourcePath, bytes } = await stereo()
  const controller = new AbortController()
  await expect(prepareProToolsTransfer({ sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 44100, bitDepth: 24, channels: 'interleaved' } }, root, undefined,
  { signal: controller.signal, report: update => {
    if (update.phase === phase && update.completed! > 0) controller.abort()
  } })).rejects.toMatchObject({ name: 'AbortError' })
  expect(await sessionFiles()).toEqual([basename(sourcePath)])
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
    expect(await sessionFiles()).toEqual([basename(sourcePath)])
    expect((await readFile(sourcePath)).equals(bytes)).toBe(true)
  } finally { vi.mocked(fileSystem.link).mockImplementation(originalLink) }
})

it('shares verified stereo media and one registry between concurrent sends', async () => {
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
  expect(b.folder).toBe(a.folder)
  expect(b.id).not.toBe(a.id)
  for (const path of paths) expect(dirname(path)).toBe(destination)
  expect(a.files[0].path).toMatch(/\.L\.wav$/)
  expect(a.files[1].path).toMatch(/\.R\.wav$/)
  expect(basename(a.folder)).toBe('.slip-sound')
  expect(await readdir(a.folder)).toEqual([TRANSFER_REGISTRY])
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
  const splitManifest = transferRecord(split)
  const interleavedManifest = transferRecord(interleaved)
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
  const db = new DatabaseSync(join(interleaved.folder, TRANSFER_REGISTRY), { readOnly: true })
  try {
    expect(db.prepare('SELECT count(*) AS n FROM media').get()!.n).toBe(2)
    expect(db.prepare('SELECT count(DISTINCT media_key) AS n FROM media').get()!.n).toBe(1)
    expect(db.prepare('SELECT count(*) AS n FROM transfers').get()!.n).toBe(8)
  } finally { db.close() }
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
  { varispeed: 1, sumToMono: true },
  { clipGainDb: -6 },
  { clipGainDb: 6 }
])('reuses identical verified media without rendering again: %j', async effects => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, ...effects, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const updates: ProToolsProgressUpdate[] = []
  const second = await prepareProToolsTransfer({ ...request, varispeed: effects.varispeed ?? 1,
    sumToMono: effects.sumToMono ?? false }, root, undefined, { report: update => updates.push(update) })
  expect(second.files).toEqual(first.files)
  expect(second.folder).toBe(first.folder)
  expect(second.id).not.toBe(first.id)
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
  expect(transferRecord(first).clipRegion).toEqual(first.clipRegion)
  expect(transferRecord(second).clipRegion).toEqual(second.clipRegion)
})

it.each([
  { layout: 'interleaved', varispeed: 1, sumToMono: false },
  { layout: 'split-mono', varispeed: 0.5, sumToMono: false },
  { layout: 'interleaved', varispeed: 0.5, sumToMono: true }
] as const)('keeps trimmed selections distinct from full-handle media and reuses identical cuts: %j', async options => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = {
    sourcePath, preserveHandles: true, region: { start: 137 / 48000, end: 651 / 48000 },
    profile: { sampleRate: 48000, bitDepth: 16, channels: options.layout },
    varispeed: options.varispeed, sumToMono: options.sumToMono
  }
  const whole = await prepareProToolsTransfer(request, root)
  const cut = await prepareProToolsTransfer({ ...request, preserveHandles: false }, root)
  expect(whole.outputFrames).toBe(1600 / options.varispeed)
  expect(whole.clipRegion).toBeDefined()
  expect(Math.abs(cut.outputFrames - 514 / options.varispeed)).toBeLessThanOrEqual(1)
  expect(cut.clipRegion).toBeUndefined()
  expect(cut.files.every(file => whole.files.every(original => original.path !== file.path))).toBe(true)
  expect(transferRecord(cut).preserveHandles).toBe(false)
  for (const file of cut.files) {
    const data = wavChannels(await readFile(file.path)).get('data')!
    expect(data.length).toBe(cut.outputFrames * file.channels * 2)
    if (options.varispeed === 1)
      expect(data).toEqual(wavChannels(bytes).get('data')!.subarray(137 * 4, 651 * 4))
  }

  const updates: ProToolsProgressUpdate[] = []
  const repeated = await prepareProToolsTransfer({ ...request, preserveHandles: false }, root, undefined,
    { report: update => updates.push(update) })
  expect(repeated.files).toEqual(cut.files)
  expect(updates.some(update => update.phase === 'render')).toBe(false)
  const moved = await prepareProToolsTransfer({ ...request, preserveHandles: false,
    region: { start: 651 / 48000, end: 1165 / 48000 } }, root)
  expect(moved.files[0].path).not.toBe(cut.files[0].path)
  expect(moved.files[0].sha256).not.toBe(cut.files[0].sha256)
  const restored = await prepareProToolsTransfer(request, root)
  expect(restored.files).toEqual(whole.files)
  expect(restored.clipRegion).toEqual(whole.clipRegion)
  expect(transferRecord(restored).preserveHandles).toBe(true)
  expect(await readFile(sourcePath)).toEqual(bytes)
}, 15000)

it('reuses the same trimmed selection after PT metadata changes and a restart without adopting full media', async () => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = {
    sourcePath, region: { start: 137 / 48000, end: 651 / 48000 },
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' }
  }
  const whole = await prepareProToolsTransfer({ ...request, preserveHandles: true }, root)
  const cut = await prepareProToolsTransfer({ ...request, preserveHandles: false }, root)
  const imported = afterProToolsSpot(await readFile(cut.files[0].path), 1)
  await writeFile(cut.files[0].path, imported)
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const repeated = await restarted.prepareProToolsTransfer({ ...request, preserveHandles: false }, root)
  expect(repeated.files[0].path).toBe(cut.files[0].path)
  expect(repeated.files[0].path).not.toBe(whole.files[0].path)
  expect(repeated.outputFrames).toBe(514)
  expect(repeated.clipRegion).toBeUndefined()
  await expect(assertMediaIdentity(repeated.files[0].path, repeated.files[0])).resolves.toBeDefined()
  expect(await readFile(repeated.files[0].path)).toEqual(imported)
  expect(await readFile(sourcePath)).toEqual(bytes)
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(3)
})

it.each([
  { varispeed: 0.5 },
  { sumToMono: true },
  { clipGainDb: -6 },
  { clipGainDb: 6 },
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

it.each([-12, 6])('renders %s dB into all samples while retaining full handles, BWF placement and the original source', async clipGainDb => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, clipGainDb, preserveHandles: true,
    region: { start: 137 / 48000, end: 651 / 48000 },
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' },
    spot: { timeReference: 123456, track: 'FX' } }
  const transfer = await prepareProToolsTransfer(request, root)
  expect(transfer.outputFrames).toBe(1600)
  expect(transfer.clipRegion).toEqual({ startFrame: 137, endFrame: 651 })
  const chunks = wavChannels(await readFile(transfer.files[0].path))
  expect(chunks.get('bext')!.readBigUInt64LE(338)).toBe(123456n)
  const data = chunks.get('data')!
  const gain = 10 ** (clipGainDb / 20)
  for (let frame = 0; frame < 1600; frame += 13)
    for (let channel = 0; channel < 2; channel++) {
      const offset = (frame * 2 + channel) * 2
      expect(Math.abs(data.readInt16LE(offset) - bytes.readInt16LE(44 + offset) * gain)).toBeLessThanOrEqual(1)
    }
  expect(transferRecord(transfer)).toMatchObject({ clipGainDb, renderMode: 'convert' })
  expect(await readFile(sourcePath)).toEqual(bytes)
})

it('retains the exact existing unity-gain UID and fast copy path for explicit 0 and -0 dB', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const sourceIdentity = await readMediaIdentity(sourcePath)
  const oldUid = createHash('sha256').update(JSON.stringify({
    version: 'protools-media-v1', sourceIdentity, sampleRate: 48000, bitDepth: 16,
    channels: 2, split: false, mono: false, playbackRate: 48000, trim: null, timeReference: null
  })).digest('hex').slice(0, 12)
  expect(first.files[0].path).toContain(`_${oldUid}.wav`)
  for (const clipGainDb of [0, -0]) {
    const repeated = await prepareProToolsTransfer({ ...request, clipGainDb }, root)
    expect(repeated.files).toEqual(first.files)
    expect(transferRecord(repeated).renderMode).toBe('copy')
  }
})

it('applies gain once after Sum to Mono and preserves the frame count', async () => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, clipGainDb: -6, sumToMono: true,
    preserveHandles: true, region: null, profile: { sampleRate: 48000, bitDepth: 32, channels: 'interleaved' } }
  const transfer = await prepareProToolsTransfer(request, root)
  expect(transfer.files).toHaveLength(1)
  expect(transfer.files[0].channels).toBe(1)
  expect(transfer.outputFrames).toBe(1600)
  const data = wavChannels(await readFile(transfer.files[0].path)).get('data')!
  for (let frame = 0; frame < 1600; frame += 17) {
    const average = (bytes.readInt16LE(44 + frame * 4) + bytes.readInt16LE(46 + frame * 4)) / (2 * 32768)
    // pan may select an intermediate 16-bit format before the volume filter.
    expect(Math.abs(data.readFloatLE(frame * 4) - average * 10 ** (-6 / 20))).toBeLessThan(1 / 32768)
  }
  expect(await readFile(sourcePath)).toEqual(bytes)
})

it.each([2, 8])('shares one gain-aware UID between interleaved and %s split channels, including varispeed and PT import metadata', async channels => {
  const sourcePath = join(root, 'multichannel.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    `aevalsrc=${Array.from({ length: channels }, (_, i) => (i + 1) * 0.05).join('|')}:s=48000:d=0.2:c=${channels === 2 ? 'stereo' : '7.1'}`,
    '-c:a', 'pcm_f32le', sourcePath])
  const original = await readFile(sourcePath)
  const request: ProToolsTransferRequest = { sourcePath, clipGainDb: -6, varispeed: 0.5, preserveHandles: true,
    region: { start: 0.05, end: 0.1 }, profile: { sampleRate: 44100, bitDepth: 32, channels: 'interleaved' } }
  const whole = await prepareProToolsTransfer(request, root)
  const splitRequest = { ...request, profile: { ...request.profile, channels: 'split-mono' as const } }
  const split = await prepareProToolsTransfer(splitRequest, root)
  expect(whole.clipRegion).toEqual({ startFrame: 4410, endFrame: 8820 })
  const uid = (path: string): string => path.match(/_([a-f0-9]{12})(?:\.[LR]|_CH\d{2})?\.wav$/)![1]
  expect(split.files.map(file => uid(file.path))).toEqual(Array(channels).fill(uid(whole.files[0].path)))
  const data = wavChannels(await readFile(whole.files[0].path)).get('data')!
  for (const [channel, file] of split.files.entries()) {
    const mono = wavChannels(await readFile(file.path)).get('data')!
    // Allow resampler DC ripple; representation equality below remains sample-exact.
    expect(mono.readFloatLE(500 * 4)).toBeCloseTo((channel + 1) * 0.05 * 10 ** (-6 / 20), 5)
    expect(mono.readFloatLE(500 * 4)).toBe(data.readFloatLE((500 * channels + channel) * 4))
  }
  for (const file of [...whole.files, ...split.files]) await writeFile(file.path, afterProToolsSpot(await readFile(file.path), 1))
  for (const [input, first] of [[request, whole], [splitRequest, split]] as const) {
    const updates: ProToolsProgressUpdate[] = []
    const again = await prepareProToolsTransfer(input, root, undefined, { report: update => updates.push(update) })
    expect(again.files.map(file => file.path)).toEqual(first.files.map(file => file.path))
    expect(updates.some(update => update.phase === 'render')).toBe(false)
    await expect(assertMediaIdentity(again.files[0].path, again.files[0])).resolves.toBeDefined()
  }
  expect(await readFile(sourcePath)).toEqual(original)
}, 15000)

it('reuses gain-rendered media after restart and keeps full-handle and trimmed-region identities separate', async () => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, clipGainDb: -6, preserveHandles: true,
    region: { start: 100 / 48000, end: 800 / 48000 },
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const other = { start: 900 / 48000, end: 1400 / 48000 }
  const handles = await prepareProToolsTransfer({ ...request, region: other }, root)
  expect(handles.files).toEqual(first.files)
  const cut = await prepareProToolsTransfer({ ...request, preserveHandles: false }, root)
  const cutOther = await prepareProToolsTransfer({ ...request, region: other, preserveHandles: false }, root)
  expect(new Set([first, cut, cutOther].map(transfer => transfer.files[0].path)).size).toBe(3)
  await writeFile(cut.files[0].path, afterProToolsSpot(await readFile(cut.files[0].path), 1))
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const repeated = await restarted.prepareProToolsTransfer({ ...request, preserveHandles: false }, root)
  expect(repeated.files[0].path).toBe(cut.files[0].path)
  expect(transferRecord(repeated).clipGainDb).toBe(-6)
  expect(await readFile(sourcePath)).toEqual(bytes)
})

it('rejects an invalid gain at the transfer boundary before reading or publishing media', async () => {
  await expect(prepareProToolsTransfer({ sourcePath: join(root, 'absent.wav'), clipGainDb: '6' as never,
    region: null, profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }, root)).rejects.toThrow('Clip Gain')
  expect(await readdir(root)).toEqual([])
})

it('keeps the media UID stable across restart without trusting stored registry fingerprints', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const db = new DatabaseSync(join(first.folder, TRANSFER_REGISTRY))
  try {
    const row = db.prepare('SELECT id, details FROM media').get()!
    const details = JSON.parse(row.details as string)
    details.files[0].sha256 = '0'.repeat(64)
    db.prepare('UPDATE media SET details=? WHERE id=?').run(JSON.stringify(details), row.id)
  } finally { db.close() }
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
  expect(await readdir(first.folder)).toEqual([TRANSFER_REGISTRY])
  expect(transferRecord(first).files).toEqual(transferRecord(second).files)
})

it('finds a verified collision replacement through the registry after restart', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const changed = await readFile(first.files[0].path)
  changed[changed.length - 1] ^= 1
  await writeFile(first.files[0].path, changed)
  const replacement = await prepareProToolsTransfer(request, root)
  expect(replacement.files[0].path).not.toBe(first.files[0].path)
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const repeated = await restarted.prepareProToolsTransfer(request, root)
  expect(repeated.files).toEqual(replacement.files)
  expect(await readFile(first.files[0].path)).toEqual(changed)
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(3)
})

it('rejects forged registry locations and verifies media independently of stored identities', async () => {
  const { sourcePath } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = await prepareProToolsTransfer(request, root)
  const changed = await readFile(first.files[0].path)
  changed[changed.length - 1] ^= 1
  await writeFile(first.files[0].path, changed)
  const db = new DatabaseSync(join(first.folder, TRANSFER_REGISTRY))
  try {
    const row = db.prepare('SELECT id, details FROM media').get()!
    const record = JSON.parse(row.details as string)
    record.files[0] = { ...record.files[0], ...await readMediaIdentity(first.files[0].path),
      path: '../' + basename(first.files[0].path) }
    db.prepare('UPDATE media SET details=? WHERE id=?').run(JSON.stringify(record), row.id)
  } finally { db.close() }
  vi.resetModules()
  const restarted = await import('./proToolsTransfer')
  const second = await restarted.prepareProToolsTransfer(request, root)
  expect(second.files[0].path).not.toBe(first.files[0].path)
  expect(second.files[0].sha256).toBe(first.files[0].sha256)
  expect(await readFile(first.files[0].path)).toEqual(changed)
})

it.each([false, true])('rolls back a failed registry commit without deleting reused media: %s', async reuse => {
  const { sourcePath, bytes } = await stereo()
  const request: ProToolsTransferRequest = { sourcePath, preserveHandles: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const first = reuse ? await prepareProToolsTransfer(request, root) : undefined
  const commit = vi.spyOn(ProToolsTransferRegistry.prototype, 'commit').mockImplementationOnce(() => {
    throw new Error('Registry write failed')
  })
  try {
    await expect(prepareProToolsTransfer(request, root)).rejects.toThrow('Registry write failed')
  } finally { commit.mockRestore() }
  if (first) {
    await expect(assertMediaIdentity(first.files[0].path, first.files[0])).resolves.toBeDefined()
    expect(transferRecord(first).files[0].path).toBe(basename(first.files[0].path))
  }
  expect(await readFile(sourcePath)).toEqual(bytes)
  expect((await readdir(root)).filter(name => name.endsWith('.wav'))).toHaveLength(first ? 2 : 1)
  const db = new DatabaseSync(join(root, '.slip-sound', TRANSFER_REGISTRY), { readOnly: true })
  try { expect(db.prepare('SELECT count(*) AS n FROM transfers').get()!.n).toBe(first ? 1 : 0) }
  finally { db.close() }
  expect(await readdir(join(root, '.slip-sound'))).toEqual([TRANSFER_REGISTRY])
})

it('uses the new registry without altering legacy transfer folders or media', async () => {
  const { sourcePath } = await stereo()
  const legacy = join(root, '.slip-sound-old-transfer')
  await fileSystem.mkdir(legacy)
  await writeFile(join(legacy, 'transfer.json'), 'legacy transfer information')
  const transfer = await prepareProToolsTransfer({ sourcePath, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }, root)
  expect(transfer.folder).toBe(join(root, '.slip-sound'))
  expect(await readFile(join(legacy, 'transfer.json'), 'utf8')).toBe('legacy transfer information')
  expect(await readdir(transfer.folder)).toEqual([TRANSFER_REGISTRY])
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
    expect(await readdir(tasks[1].value.folder)).toEqual([TRANSFER_REGISTRY])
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
    expect((await sessionFiles()).sort()).toEqual([basename(sourcePath), basename(collision)].sort())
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
  const manifest = transferRecord(transfer)
  expect(manifest.spot).toMatchObject({ mode: 'manual-bwf', unit: 'samples-since-midnight', ...spot })
  expect(manifest.files[0].path).toBe(basename(transfer.files[0].path))
  expect(dirname(transfer.files[0].path)).toBe(root)
  expect(await readdir(transfer.folder)).toEqual([TRANSFER_REGISTRY])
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
  const manifest = transferRecord(adapted)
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
  expect((await sessionFiles()).sort()).toEqual(before)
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

it.each(['5.0', '5.0(side)'])('pads %s with a silent LFE, preserves each source channel and reuses its distinct media', async layout => {
  const sourcePath = join(root, 'five.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    `aevalsrc=0.1|0.2|0.3|0.4|0.5:s=48000:d=0.05:c=${layout}`, '-c:a', 'pcm_s16le', sourcePath])
  const original = await readFile(sourcePath)
  const request: ProToolsTransferRequest = { sourcePath, expectedChannels: 5, padLfe: true, region: null, preserveHandles: true,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const raw = await prepareProToolsTransfer({ ...request, padLfe: false }, root)
  const padded = await prepareProToolsTransfer(request, root)
  expect(padded.sourceChannels).toBe(5)
  expect(padded.files[0]).toMatchObject({ channels: 6, channelMask: 63 })
  expect(padded.outputFrames).toBe(raw.outputFrames)
  expect(padded.files[0].path).not.toBe(raw.files[0].path)
  validateTransferTarget(padded, 6)
  const input = wavChannels(original).get('data')!, output = wavChannels(await readFile(padded.files[0].path)).get('data')!
  for (let frame = 0; frame < padded.outputFrames; frame++) {
    expect(output.readInt16LE((frame * 6 + 3) * 2)).toBe(0)
    for (const [channel, from] of [0, 1, 2, null, 3, 4].entries()) if (from !== null)
      expect(output.readInt16LE((frame * 6 + channel) * 2)).toBe(input.readInt16LE((frame * 5 + from) * 2))
  }
  const updates: ProToolsProgressUpdate[] = []
  const repeated = await prepareProToolsTransfer(request, root, undefined, { report: value => updates.push(value) })
  expect(repeated.files).toEqual(padded.files)
  expect(updates.some(value => value.phase === 'render')).toBe(false)
  expect(transferRecord(padded).padLfe).toBe(true)
  expect(await readFile(sourcePath)).toEqual(original)
}, 15000)

it('preserves 5.0 routing and silent LFE through session-rate conversion, varispeed, gain and region handles', async () => {
  const sourcePath = join(root, 'processed-five.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.1|0.2|0.3|0.4|0.5:s=48000:d=0.2:c=5.0', '-c:a', 'pcm_s24le', sourcePath])
  const request: ProToolsTransferRequest = { sourcePath, expectedChannels: 5, padLfe: true,
    region: { start: .05, end: .15 }, preserveHandles: true, varispeed: .5, clipGainDb: -6.020599913279624,
    profile: { sampleRate: 44100, bitDepth: 24, channels: 'interleaved' } }
  const control = await prepareProToolsTransfer({ ...request, padLfe: false }, root)
  const result = await prepareProToolsTransfer(request, root)
  expect(result.files[0]).toMatchObject({ channels: 6, channelMask: 63 })
  expect(result.outputFrames).toBe(17640)
  expect(result.clipRegion).toEqual({ startFrame: 4410, endFrame: 13230 })
  const output = wavChannels(await readFile(result.files[0].path)).get('data')!
  const unpadded = wavChannels(await readFile(control.files[0].path)).get('data')!
  for (let frame = 0; frame < result.outputFrames; frame++) expect(output.readIntLE((frame * 6 + 3) * 3, 3)).toBe(0)
  for (let frame = 200; frame < result.outputFrames - 200; frame += 17)
    for (const [channel, from] of [0, 1, 2, null, 3, 4].entries()) if (from !== null)
      expect(Math.abs(output.readIntLE((frame * 6 + channel) * 3, 3) - unpadded.readIntLE((frame * 5 + from) * 3, 3))).toBeLessThanOrEqual(1)
}, 15000)

it('prepares +200% varispeed with correct handles and reuses only the matching rendered media', async () => {
  const sourcePath = join(root, 'fast-varispeed.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.3*sin(2*PI*440*t):s=48000:d=0.3', '-c:a', 'pcm_s16le', sourcePath])
  const original = await readFile(sourcePath)
  const request: ProToolsTransferRequest = { sourcePath, region: { start: .03, end: .18 }, preserveHandles: true,
    varispeed: 3, profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  const faster = await prepareProToolsTransfer(request, root)
  const previousLimit = await prepareProToolsTransfer({ ...request, varispeed: 2 }, root)
  expect(faster.outputFrames).toBe(4800)
  expect(faster.clipRegion).toEqual({ startFrame: 480, endFrame: 2880 })
  expect(faster.files[0].path).toMatch(/__vs300_[a-f0-9]{12}\.wav$/)
  expect(faster.files[0].path).not.toBe(previousLimit.files[0].path)
  const updates: ProToolsProgressUpdate[] = []
  const repeated = await prepareProToolsTransfer(request, root, undefined, { report: update => updates.push(update) })
  expect(repeated.files).toEqual(faster.files)
  expect(updates.some(update => update.phase === 'render')).toBe(false)
  expect(transferRecord(faster).varispeed).toBe(3)
  const trimmed = await prepareProToolsTransfer({ ...request, preserveHandles: false }, root)
  expect(trimmed.outputFrames).toBe(2400)
  expect(trimmed.files[0].path).not.toBe(faster.files[0].path)
  expect(await readFile(sourcePath)).toEqual(original)
})

it('leaves existing six-channel media and its Smart Transfer identity unchanged', async () => {
  const sourcePath = join(root, 'already-six.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.1|0.2|0.3|0|0.4|0.5:s=48000:d=0.02:c=5.1', '-c:a', 'pcm_s24le', sourcePath])
  const request: ProToolsTransferRequest = { sourcePath, region: null,
    profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' } }
  const original = await prepareProToolsTransfer(request, root)
  const same = await prepareProToolsTransfer({ ...request, padLfe: true }, root)
  expect(same.files).toEqual(original.files)
  expect(same.files[0].channels).toBe(6)
  expect(transferRecord(same).padLfe).toBeUndefined()
})

it('does not mistake a five-channel 4.1 layout or an unidentified layout for 5.0', async () => {
  const sourcePath = join(root, 'other-five.wav')
  execFileSync(getFfmpegPath()!, ['-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.1|0.2|0.3|0.4|0.5:s=48000:d=0.02:c=4.1', '-c:a', 'pcm_s16le', sourcePath])
  const request: ProToolsTransferRequest = { sourcePath, padLfe: true, region: null,
    profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' } }
  await expect(prepareProToolsTransfer(request, root)).rejects.toThrow('identified L/R/C/Ls/Rs')
  const bytes = await readFile(sourcePath)
  const fmt = bytes.indexOf(Buffer.from('fmt ')); bytes.writeUInt32LE(0, fmt + 8 + 20)
  await writeFile(sourcePath, bytes)
  await expect(prepareProToolsTransfer(request, root)).rejects.toThrow('identified L/R/C/Ls/Rs')
})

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
  expect(a.folder).toBe(b.folder)
  expect(a.id).not.toBe(b.id)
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
  const manifest = transferRecord(transfer)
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
