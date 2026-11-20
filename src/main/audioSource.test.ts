import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  countMatchingSounds,
  countSounds,
  getSoundByPath,
  openDatabase,
  searchSelectionPage,
  searchSounds
} from './db'
import { reindexFolder, sourceIdentity } from './indexer'
import { reconnectCatalog } from './catalogs'
import { assertSourceIdentity, readSourceIdentity, splitAudioSource } from './audioSource'
import { servePreviewAudio } from './previewAudio'
import { prepareProToolsTransfer } from './proToolsTransfer'
import { exportRegion } from './export'
import { getWaveformPeaks } from './peaks'

vi.mock('electron', () => ({ app: { getPath: () => root } }))

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ss-split-source-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
const labels = ['L', 'R', 'C', 'LFE', 'Ls', 'Rs']
function wave(value: number, frames = 4800): Buffer {
  const b = Buffer.alloc(44 + frames * 2)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(48000, 24)
  b.writeUInt32LE(96000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(frames * 2, 40)
  for (let i = 0; i < frames; i++) b.writeInt16LE(value, 44 + i * 2)
  return b
}
async function fixture(count = 6) {
  const files = labels.slice(0, count).map((label) => join(root, `Scene.${label}.wav`))
  await Promise.all(files.map((path, index) => writeFile(path, wave((index + 1) * 1000))))
  return files
}
function data(b: Buffer): Buffer {
  for (let i = 12; i + 8 <= b.length;) {
    const n = b.readUInt32LE(i + 4)
    if (b.toString('ascii', i, i + 4) === 'data') return b.subarray(i + 8, i + 8 + n)
    i += 8 + n + (n % 2)
  }
  throw new Error('No audio data')
}

it('indexes a complete 5.1 set once, filters by six channels and preserves every physical record and popularity through rescans', async () => {
  const paths = await fixture()
  const db = openDatabase(root)
  try {
    await reindexFolder(db, root)
    const [row] = searchSounds(db, { query: '' })
    expect(countSounds(db)).toBe(1)
    expect(row).toMatchObject({ path: paths[0], filename: 'Scene.wav', channels: 6 })
    expect(db.prepare('SELECT count(*) AS n FROM sounds').get()?.n).toBe(6)
    db.prepare('UPDATE sounds SET popularity = 37 WHERE path = ?').run(paths[0])
    db.prepare('UPDATE sounds SET popularity = 9 WHERE path = ?').run(paths[1])
    await reindexFolder(db, root)
    expect(searchSounds(db, { query: '', channels: 1 })).toHaveLength(0)
    expect(countMatchingSounds(db, { query: 'Scene', minChannels: 3 })).toBe(1)
    expect(searchSelectionPage(db, { query: 'Scene' })).toHaveLength(1)
    expect(getSoundByPath(db, paths[1])).toMatchObject({ id: row.id, channels: 6, popularity: 37 })
    await rename(paths[1], paths[1] + '.held')
    await reindexFolder(db, root)
    expect(searchSounds(db, { query: '', availableOnly: true })).toHaveLength(5)
    expect(getSoundByPath(db, paths[1])?.popularity).toBe(9)
    await rename(paths[1] + '.held', paths[1])
    await reindexFolder(db, root)
    expect(countSounds(db)).toBe(1)
    expect(searchSounds(db, { query: '' })[0]).toMatchObject({
      id: row.id,
      popularity: 37,
      channels: 6
    })
  } finally {
    db.close()
  }
})

it('does not merge incomplete or unequal-duration surround sets', async () => {
  const paths = await fixture(5)
  expect(await splitAudioSource(paths[0])).toBeUndefined()
  await writeFile(join(root, 'Scene.Rs.wav'), wave(6000, 4600))
  expect(await splitAudioSource(paths[0])).toBeUndefined()
})

it('restores the current physical channel count when a previously grouped primary file becomes stereo', async () => {
  const paths = await fixture()
  const db = openDatabase(root)
  try {
    await reindexFolder(db, root)
    const stereo = Buffer.alloc(44 + 4800 * 4)
    wave(1000).copy(stereo, 0, 0, 44)
    stereo.writeUInt32LE(stereo.length - 8, 4)
    stereo.writeUInt16LE(2, 22)
    stereo.writeUInt32LE(192000, 28)
    stereo.writeUInt16LE(4, 32)
    stereo.writeUInt32LE(4800 * 4, 40)
    await writeFile(paths[0], stereo)
    await reindexFolder(db, root)
    expect(getSoundByPath(db, paths[0])).toMatchObject({
      channels: 2,
      filename: 'Scene.L.wav',
      filesize: stereo.length
    })
    expect(countSounds(db)).toBe(6)
  } finally {
    db.close()
  }
})

it('previews all six channels in WAV order and prepares interleaved/split/mono media with full handles and unchanged originals', async () => {
  const paths = await fixture()
  const identity = await readSourceIdentity(paths[0])
  const peaks = await getWaveformPeaks(paths[0], 'detail')
  expect(peaks.sourceChannels).toBe(6)
  for (let channel = 0; channel < 6; channel++) expect(peaks.channels[channel][0]).toBeCloseTo((channel + 1) * 1000 / 32768, 6)
  const headers = new Headers()
  const info = await (
    await servePreviewAudio(paths[0], new URLSearchParams({ preview: 'info' }), headers, 'null')
  ).json()
  expect(info.channels).toBe(6)
  const response = await servePreviewAudio(
    paths[0],
    new URLSearchParams({
      preview: 'chunk',
      version: info.version,
      start: '0',
      seconds: '.05',
      rate: '48000'
    }),
    headers,
    'null'
  )
  expect(response.status).toBe(200)
  const pcm = Buffer.from(await response.arrayBuffer())
  for (let channel = 0; channel < 6; channel++)
    expect(pcm.readFloatLE(24 + (100 * 6 + channel) * 4)).toBeCloseTo(
      ((channel + 1) * 1000) / 32768,
      6
    )
  for (const layout of ['interleaved', 'split-mono'] as const) {
    const transfer = await prepareProToolsTransfer(
      {
        sourcePath: paths[0],
        expectedChannels: 6,
        preserveHandles: true,
        region: { start: 0.02, end: 0.06 },
        profile: { sampleRate: 48000, bitDepth: 16, channels: layout }
      },
      root
    )
    expect(transfer.sourceChannels).toBe(6)
    expect(transfer.outputFrames).toBe(4800)
    expect(transfer.clipRegion).toEqual({ startFrame: 960, endFrame: 2880 })
    expect(transfer.files).toHaveLength(layout === 'interleaved' ? 1 : 6)
    for (let channel = 0; channel < 6; channel++) {
      const audio = data(
        await readFile(transfer.files[layout === 'interleaved' ? 0 : channel].path)
      )
      const offset = layout === 'interleaved' ? (100 * 6 + channel) * 2 : 100 * 2
      expect(audio.readInt16LE(offset)).toBe((channel + 1) * 1000)
    }
  }
  const mono = join(root, 'mono.wav')
  await exportRegion({
    sourcePath: paths[0],
    destPath: mono,
    format: 'wav',
    sampleRate: 48000,
    bitDepth: 16,
    sumToMono: true
  })
  expect(Math.abs(data(await readFile(mono)).readInt16LE(100 * 2) - 3500)).toBeLessThanOrEqual(1)
  expect(await readSourceIdentity(paths[0])).toEqual(identity)
})

it('rejects a changed non-primary channel even when every filename and file size stays the same', async () => {
  const paths = await fixture()
  const identity = await readSourceIdentity(paths[0])
  await writeFile(paths[4], wave(-5000))
  await expect(assertSourceIdentity(paths[0], identity)).rejects.toMatchObject({
    code: 'MEDIA_IDENTITY_UNVERIFIED'
  })
  await expect(
    prepareProToolsTransfer(
      {
        sourcePath: paths[0],
        region: null,
        profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' }
      },
      root,
      identity
    )
  ).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
})

it('reuses a complete split source and changes the transfer UID when a non-primary member changes', async () => {
  const paths = await fixture()
  const request = { sourcePath: paths[0], region: null, preserveHandles: true,
    profile: { sampleRate: 48000, bitDepth: 16 as const, channels: 'interleaved' as const } }
  const first = await prepareProToolsTransfer(request, root)
  const original = await readFile(first.files[0].path)
  const repeated = await prepareProToolsTransfer(request, root)
  expect(repeated.files).toEqual(first.files)
  await writeFile(paths[4], wave(-5000))
  const changed = await prepareProToolsTransfer(request, root)
  expect(changed.files[0].path).not.toBe(first.files[0].path)
  expect(data(await readFile(changed.files[0].path)).readInt16LE((100 * 6 + 4) * 2)).toBe(-5000)
  expect(await readFile(first.files[0].path)).toEqual(original)
})

it('rebases grouped paths on library reconnection without losing its logical ID or Popularity', async () => {
  const beforeFolder = join(root, 'before'),
    afterFolder = join(root, 'after')
  await mkdir(beforeFolder)
  await Promise.all(
    labels.map((label, index) =>
      writeFile(join(beforeFolder, `Scene.${label}.wav`), wave((index + 1) * 1000))
    )
  )
  const filename = join(root, 'catalog.sqlite')
  const db = openDatabase(beforeFolder, filename)
  try {
    const identity = (await sourceIdentity(beforeFolder)).key
    db.exec(
      'CREATE TABLE catalog_source(id INTEGER PRIMARY KEY, folder TEXT, identity TEXT, opened_at INTEGER)'
    )
    db.prepare('INSERT INTO catalog_source VALUES(1, ?, ?, 1)').run(beforeFolder, identity)
    await reindexFolder(db, beforeFolder)
    const first = searchSounds(db, { query: '' })[0]
    db.prepare('UPDATE sounds SET popularity = 17 WHERE id = ?').run(first.id)
    await rename(beforeFolder, afterFolder)
    const alias = join(root, 'after-alias')
    await symlink(afterFolder, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const catalog = { db, filename, source: { folder: beforeFolder, identity, openedAt: 1 } }
    await reconnectCatalog(root, catalog, alias)
    const canonicalFolder = await realpath(afterFolder)
    expect(catalog.source.folder).toBe(canonicalFolder)
    const expected = {
      id: first.id,
      channels: 6,
      popularity: 17,
      path: join(canonicalFolder, 'Scene.L.wav')
    }
    expect(getSoundByPath(db, join(canonicalFolder, 'Scene.R.wav'))).toMatchObject(expected)
    // Match scanCatalog: enumerate the canonical root returned by reconnectCatalog.
    await reindexFolder(db, catalog.source.folder)
    expect(getSoundByPath(db, join(canonicalFolder, 'Scene.R.wav'))).toMatchObject(expected)
    expect(countSounds(db)).toBe(1)
  } finally {
    db.close()
  }
})
