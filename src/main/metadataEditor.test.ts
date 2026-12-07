import { randomUUID, createHash } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  readdir,
  realpath,
  rm,
  chmod,
  copyFile
} from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { Blowfish } from 'egoroof-blowfish'
import { activateCatalog, type OpenCatalog } from './catalogs'
import { reindexFolder, sourceIdentity } from './indexer'
import * as database from './db'
import { readCatalogMedia, decodeSmedDocument, metadataXml } from './mediaMetadata'
import { readEditableMetadata, saveEditableMetadata, recoverMetadataEdits } from './metadataEditor'
import { writeWaveMetadata } from './waveMetadataWriter'
import { MetadataBatch } from './batchMetadata'
import { saveSyncPoint, savedSyncPoint } from './syncPoints'
import { editableMetadata, type EditableMetadata } from '../shared/metadataEditing'
import ucs from './ucs-8.2.1.json'

vi.mock('./catalogReaders', () => ({
  readCatalog: async (filename: string, query: { folder: string }) => {
    const { openDatabase } = await import('./db')
    const prepared = openDatabase(query.folder, filename)
    prepared.close()
    return true
  }
}))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename), link: vi.fn(fs.link) }
})
let root: string, audio: string, recovery: string
let catalog: OpenCatalog | undefined
let batch: MetadataBatch | undefined
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ss-metadata-edit-')))
  audio = join(root, 'audio')
  recovery = join(root, 'recovery')
  await mkdir(audio)
})
afterEach(async () => {
  vi.restoreAllMocks()
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.rename).mockReset().mockImplementation(actual.rename)
  vi.mocked(fs.link).mockReset().mockImplementation(actual.link)
  await batch?.close()
  batch = undefined
  catalog?.db.close()
  catalog = undefined
  await rm(root, { recursive: true, force: true })
})
function chunk(id: string, value: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(id)
  head.writeUInt32LE(value.length, 4)
  return Buffer.concat([head, value, Buffer.alloc(value.length % 2)])
}
function smed(xml: string): Buffer {
  const plain = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')])
  const cipher = new Blowfish('u7w58he4746', Blowfish.MODE.ECB, Blowfish.PADDING.NULL)
  const encrypted = Buffer.from(cipher.encode(plain)).subarray(0, Math.ceil(plain.length / 8) * 8)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(plain.length)
  return chunk('SMED', Buffer.concat([length, encrypted]))
}
function wave(options: { rf64?: boolean; plain?: boolean; description?: Buffer } = {}): Buffer {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1)
  fmt.writeUInt16LE(1, 2)
  fmt.writeUInt32LE(48000, 4)
  fmt.writeUInt32LE(96000, 8)
  fmt.writeUInt16LE(2, 12)
  fmt.writeUInt16LE(16, 14)
  const bext = Buffer.alloc(630)
  ;(options.description ?? Buffer.from('Old description')).copy(bext)
  bext.write('Recorder', 256)
  bext.write('Stable source reference', 288)
  bext.writeBigUInt64LE(12345n, 338)
  bext.writeUInt16LE(2, 346)
  bext.fill(0x5a, 348, 412)
  bext.writeInt16LE(-2300, 412)
  bext.write('Preserved coding history', 602)
  const pcm = Buffer.alloc(400)
  for (let frame = 0; frame < 200; frame++) pcm.writeInt16LE(frame * 13 - 1000, frame * 2)
  const data = chunk('data', pcm)
  if (options.rf64) data.writeUInt32LE(0xffffffff, 4)
  const ds64 = Buffer.alloc(28)
  ds64.writeBigUInt64LE(BigInt(pcm.length), 8)
  ds64.writeBigUInt64LE(200n, 16)
  const parts = [
    Buffer.from('WAVE'),
    ...(options.rf64 ? [chunk('ds64', ds64)] : []),
    chunk('fmt ', fmt),
    ...(options.plain ? [] : [chunk('bext', bext)]),
    chunk('JUNK', Buffer.from('Unknown odd chunk')),
    data,
    chunk(
      'iXML',
      Buffer.from(
        `<BWFXML><PROJECT>Keep project</PROJECT><CATID>${Object.keys(ucs)[0]}</CATID><BWF><BWF_DESCRIPTION>Keep extended iXML description</BWF_DESCRIPTION><BWF_ORIGINATOR>Keep iXML recorder</BWF_ORIGINATOR></BWF><USER><CUSTOM>Keep user data</CUSTOM></USER></BWFXML>`
      )
    ),
    chunk(
      'LIST',
      Buffer.concat([
        Buffer.from('INFO'),
        chunk('IART', Buffer.from('Keep artist\0')),
        chunk('ICMT', Buffer.from('Keep unrelated comments\0'))
      ])
    ),
    chunk('ID3 ', Buffer.from('opaque legacy data')),
    ...(options.plain
      ? []
      : [
          smed(
            `<MAGIC><Library>Old library</Library><Source>Old source</Source><Category>Old category</Category><Subcategory>Old subcategory</Subcategory><Description>${'Keep extended description '.repeat(300)}</Description><PRIVATE><VALUE>Keep Soundminer data</VALUE></PRIVATE></MAGIC>`
          )
        ])
  ]
  const body = Buffer.concat(parts),
    header = Buffer.alloc(8)
  header.write(options.rf64 ? 'RF64' : 'RIFF')
  header.writeUInt32LE(options.rf64 ? 0xffffffff : body.length, 4)
  const bytes = Buffer.concat([header, body])
  if (options.rf64) bytes.writeBigUInt64LE(BigInt(bytes.length - 8), 20)
  return bytes
}
function chunks(bytes: Buffer): Map<string, Buffer> {
  const result = new Map<string, Buffer>()
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', at, at + 4)
    const raw = bytes.readUInt32LE(at + 4)
    const size = raw === 0xffffffff ? Number(bytes.readBigUInt64LE(28)) : raw
    result.set(id, bytes.subarray(at + 8, at + 8 + size))
    at += 8 + size + (size % 2)
  }
  return result
}
async function initialize(names = ['sound.wav'], bytes = wave()): Promise<string[]> {
  const paths = names.map((name) => join(audio, name))
  for (const path of paths) await writeFile(path, bytes)
  catalog = await activateCatalog(join(root, 'catalogs'), audio)
  await reindexFolder(catalog.db, audio)
  return paths
}
const edited: EditableMetadata = {
  description: 'Forêt & échos <nuit>',
  category: 'New category',
  library: 'New library',
  source: 'New source'
}

it.each([false, true])(
  'writes all fields in a %s RF64 file while preserving PCM, timing and unrelated metadata',
  async (rf64) => {
    const bytes = wave({ rf64 })
    const [path] = await initialize(['source.wav'], bytes)
    catalog!.db.exec('UPDATE sounds SET popularity=37')
    const before = await readEditableMetadata(catalog!, recovery, path)
    const original = database.getSoundByPath(catalog!.db, path)!
    const saved = await saveEditableMetadata(catalog!, recovery, {
      path,
      version: before.version,
      fields: edited
    })
    const output = await readFile(path),
      old = chunks(bytes),
      current = chunks(output)
    for (const key of ['data', 'fmt ', 'JUNK', 'ID3 '])
      expect(current.get(key)).toEqual(old.get(key))
    expect(current.get('bext')!.subarray(256)).toEqual(old.get('bext')!.subarray(256))
    expect(current.get('iXML')!.toString()).toContain('<PROJECT>Keep project</PROJECT>')
    expect(current.get('iXML')!.toString()).toContain('<CUSTOM>Keep user data</CUSTOM>')
    const xml = metadataXml(current.get('iXML')!)!
    expect(xml.getElementsByTagName('BWF_DESCRIPTION')[0].textContent).toBe(edited.description)
    expect(xml.getElementsByTagName('BWF_ORIGINATOR')[0].textContent).toBe('Keep iXML recorder')
    const smed = decodeSmedDocument(current.get('SMED')!)!
    expect(smed.getElementsByTagName('VALUE')[0].textContent).toBe('Keep Soundminer data')
    expect(smed.getElementsByTagName('Library')[0].textContent).toBe(edited.library)
    expect(current.get('LIST')!.includes(Buffer.from('Keep artist'))).toBe(true)
    expect(current.get('LIST')!.includes(Buffer.from('Keep unrelated comments'))).toBe(true)
    const fresh = await readEditableMetadata(catalog!, recovery, path)
    expect(fresh.fields).toEqual(edited)
    expect(fresh.version).not.toBe(before.version)
    expect(saved).toMatchObject({ id: original.id, popularity: 37, category: edited.category })
    for (const query of ['Forêt', 'New category', 'New library', 'New source'])
      expect(database.searchSounds(catalog!.db, { query }).map((row) => row.id)).toEqual([
        original.id
      ])
    expect(database.countMatchingSounds(catalog!.db, { query: 'Old library' })).toBe(0)
    if (rf64) expect(output.readBigUInt64LE(20)).toBe(BigInt(output.length - 8))
    else expect(output.readUInt32LE(4)).toBe(output.length - 8)
    expect(await readdir(recovery)).toEqual([])
    expect(await readdir(audio)).toEqual(['source.wav'])
    await reindexFolder(catalog!.db, audio)
    expect(database.getSoundByPath(catalog!.db, path)).toMatchObject({
      id: original.id,
      popularity: 37,
      metadata: {
        library: edited.library,
        source: edited.source,
        bwf: { description: edited.description }
      }
    })
  }
)

it('adds standard metadata to a plain BWF and preserves legacy non-UTF8 descriptions when changing another field', async () => {
  const plain = join(audio, 'plain.bwf'),
    legacy = join(audio, 'legacy.wav')
  await writeFile(plain, wave({ plain: true }))
  const legacyBytes = wave({ description: Buffer.alloc(200, 0xe9) })
  await writeFile(legacy, legacyBytes)
  catalog = await activateCatalog(join(root, 'catalogs'), audio)
  await reindexFolder(catalog.db, audio)
  for (const path of [plain, legacy]) {
    const snapshot = await readEditableMetadata(catalog, recovery, path)
    await saveEditableMetadata(catalog, recovery, {
      ...snapshot,
      fields: { ...snapshot.fields, library: 'Changed library' }
    })
    expect((await readEditableMetadata(catalog, recovery, path)).fields.library).toBe(
      'Changed library'
    )
  }
  expect(chunks(await readFile(legacy)).get('bext')).toEqual(chunks(legacyBytes).get('bext'))
  const saved = chunks(await readFile(legacy))
  expect(
    decodeSmedDocument(saved.get('SMED')!)!.getElementsByTagName('Description')[0].textContent
  ).toBe('Keep extended description '.repeat(300))
  expect(
    metadataXml(saved.get('iXML')!)!.getElementsByTagName('BWF_DESCRIPTION')[0].textContent
  ).toBe('Keep extended iXML description')
})

it('clears all fields explicitly without resurrecting old Soundminer, INFO or UCS categories', async () => {
  const [path] = await initialize()
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  const fields = { description: '', category: '', library: '', source: '' }
  const saved = await saveEditableMetadata(catalog!, recovery, {
    path,
    version: snapshot.version,
    fields
  })
  expect((await readEditableMetadata(catalog!, recovery, path)).fields).toEqual(fields)
  expect(saved.category).toBe('Uncategorized')
  expect(saved.subcategory).toBeNull()
  expect((await readCatalogMedia(path, (await fs.stat(path)).size)).metadata.ucs).toBeDefined()
})

it.each([2, 6])(
  'edits all %i split members and immediately preserves one logical result and Popularity',
  async (count) => {
    const labels = count === 2 ? ['L', 'R'] : ['L', 'R', 'C', 'LFE', 'Ls', 'Rs']
    const paths = await initialize(labels.map((label) => `Surround.${label}.wav`))
    const original = wave()
    catalog!.db.exec('UPDATE sounds SET popularity=19')
    const snapshot = await readEditableMetadata(catalog!, recovery, paths[0])
    expect(snapshot.files).toBe(count)
    const saved = await saveEditableMetadata(catalog!, recovery, {
      path: paths[0],
      version: snapshot.version,
      fields: edited
    })
    expect(saved).toMatchObject({ channels: count, popularity: 19, filename: 'Surround.wav' })
    for (const path of paths) {
      const bytes = await readFile(path)
      expect(chunks(bytes).get('data')).toEqual(chunks(original).get('data'))
      expect(editableMetadata((await readCatalogMedia(path, bytes.length)).metadata)).toEqual(
        edited
      )
    }
    expect(database.countMatchingSounds(catalog!.db, { query: 'New library' })).toBe(1)
    expect(catalog!.db.prepare('SELECT count(*) AS n FROM sound_members').get()!.n).toBe(count - 1)
    await reindexFolder(catalog!.db, audio)
    expect(database.searchSounds(catalog!.db, { query: 'New source' })).toHaveLength(1)
  }
)

it('does no writes on an unchanged Save and refuses stale snapshots or oversized edits', async () => {
  const [path] = await initialize()
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  const bytes = await readFile(path)
  await saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: snapshot.fields })
  expect(await readFile(path)).toEqual(bytes)
  await expect(
    saveEditableMetadata(catalog!, recovery, {
      ...snapshot,
      fields: { ...snapshot.fields, description: 'é'.repeat(129) }
    })
  ).rejects.toThrow('256')
  expect(await readFile(path)).toEqual(bytes)
  const externallyChanged = Buffer.from(bytes)
  externallyChanged[bytes.length - 2] ^= 1
  await writeFile(path, externallyChanged)
  await expect(
    saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  ).rejects.toThrow('changed since')
  expect(await readFile(path)).toEqual(externallyChanged)
})

it('never edits only the primary channel of an indexed split whose other channel became unavailable', async () => {
  const paths = await initialize(['Pair.L.wav', 'Pair.R.wav'])
  const snapshot = await readEditableMetadata(catalog!, recovery, paths[0])
  const original = await readFile(paths[0])
  await fs.unlink(paths[1])
  await expect(
    saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  ).rejects.toThrow('split source is incomplete')
  expect(await readFile(paths[0])).toEqual(original)
  expect(await readdir(recovery)).toEqual([])
})

it('preserves the entire container when a split member already has the requested values', async () => {
  const [path] = await initialize()
  const bytes = await readFile(path)
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  const unchanged = join(audio, 'unchanged.wav')
  await writeWaveMetadata(path, unchanged, snapshot.fields)
  expect(await readFile(unchanged)).toEqual(bytes)
})

it('edits legacy RIFF files that store the total file length and normalizes their header', async () => {
  const bytes = wave()
  // Some legacy writers include RIFF's own eight bytes in this field.
  bytes.writeUInt32LE(bytes.length, 4)
  const [path] = await initialize(['legacy-length.wav'], bytes)
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  await saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  const output = await readFile(path)
  expect(output.readUInt32LE(4)).toBe(output.length - 8)
  for (const id of ['data', 'fmt ', 'JUNK', 'ID3 '])
    expect(chunks(output).get(id)).toEqual(chunks(bytes).get(id))
  expect(chunks(output).get('bext')!.subarray(256)).toEqual(
    chunks(bytes).get('bext')!.subarray(256)
  )
  expect((await readEditableMetadata(catalog!, recovery, path)).fields).toEqual(edited)
})

it.each([
  { id: 'SNDM', countedPad: false, trailer: '' },
  { id: 'ovwf', countedPad: true, trailer: '' },
  { id: 'JUNK', countedPad: false, trailer: 'Opaque trailer retained' }
])('normalizes an omitted terminal $id alignment byte (countedPad=$countedPad) without changing payloads', async ({ id, countedPad, trailer }) => {
  const payload = Buffer.alloc(257, 0x34)
  const unpadded = chunk(id, payload).subarray(0, -1)
  const container = Buffer.concat([wave(), unpadded])
  container.writeUInt32LE(container.length - 8 + Number(countedPad), 4)
  const bytes = Buffer.concat([container, Buffer.from(trailer)])
  const [path] = await initialize(['terminal-odd.wav'], bytes)
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  await saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  const output = await readFile(path), end = output.readUInt32LE(4) + 8
  expect(end % 2).toBe(0)
  expect(output.subarray(end)).toEqual(Buffer.from(trailer))
  expect(chunks(output).get(id)).toEqual(payload)
  for (const preserved of ['fmt ', 'data']) expect(chunks(output).get(preserved)).toEqual(chunks(bytes).get(preserved))
  expect((await readEditableMetadata(catalog!, recovery, path)).fields).toEqual(edited)
})

it.each([false, true])('pads a terminal odd audio payload in RF64=%s while preserving every 8-bit PCM sample', async rf64 => {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1, 0); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(48000, 4)
  fmt.writeUInt32LE(48000, 8); fmt.writeUInt16LE(1, 12); fmt.writeUInt16LE(8, 14)
  const samples = Buffer.from([0, 32, 128, 224, 255]), data = chunk('data', samples).subarray(0, -1)
  if (rf64) data.writeUInt32LE(0xffffffff, 4)
  const ds64 = Buffer.alloc(28); ds64.writeBigUInt64LE(5n, 8); ds64.writeBigUInt64LE(5n, 16)
  const body = Buffer.concat([Buffer.from('WAVE'), ...(rf64 ? [chunk('ds64', ds64)] : []), chunk('fmt ', fmt), data])
  const header = Buffer.alloc(8); header.write(rf64 ? 'RF64' : 'RIFF'); header.writeUInt32LE(rf64 ? 0xffffffff : body.length, 4)
  const bytes = Buffer.concat([header, body])
  if (rf64) bytes.writeBigUInt64LE(BigInt(bytes.length - 8 + 1), 20)
  const [path] = await initialize(['odd-pcm.wav'], bytes)
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  await saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  const output = await readFile(path)
  expect(chunks(output).get('data')).toEqual(samples)
  expect(chunks(output).get('fmt ')).toEqual(fmt)
  expect((await readCatalogMedia(path, output.length)).pcm?.frames).toBe(5)
  expect((rf64 ? Number(output.readBigUInt64LE(20)) + 8 : output.readUInt32LE(4) + 8)).toBe(output.length)
  expect(output.length % 2).toBe(0)
})

it('preserves an unpadded container byte-for-byte when the requested metadata is unchanged', async () => {
  const bytes = Buffer.concat([wave(), chunk('SNDM', Buffer.alloc(257, 0x34)).subarray(0, -1)])
  bytes.writeUInt32LE(bytes.length - 8 + 1, 4)
  const [path] = await initialize(['unchanged-unpadded.wav'], bytes)
  const fields = (await readEditableMetadata(catalog!, recovery, path)).fields
  const output = join(audio, 'same.wav')
  await writeWaveMetadata(path, output, fields)
  expect(await readFile(output)).toEqual(bytes)
})

it.each(['payload', 'trailer', 'even-header'])('does not disguise genuine %s truncation as missing terminal padding', async kind => {
  let bytes: Buffer
  if (kind === 'even-header') { bytes = wave(); bytes.writeUInt32LE(bytes.length - 8 + 1, 4) }
  else {
    const malformed = chunk('SNDM', Buffer.alloc(257, 0x34)).subarray(0, -2)
    const container = Buffer.concat([wave(), malformed]); container.writeUInt32LE(container.length - 8, 4)
    bytes = kind === 'trailer' ? Buffer.concat([container, Buffer.from('TRAILER DATA')]) : container
  }
  const [path] = await initialize(['bad-payload.wav'], bytes)
  await expect(writeWaveMetadata(path, join(audio, 'rejected.wav'), edited)).rejects.toThrow(/Invalid WAV chunk/)
  expect(await readFile(path)).toEqual(bytes)
})

it.each([4, 8, 16])(
  'still rejects genuinely truncated chunks with %i missing bytes',
  async (missing) => {
    const whole = wave()
    const truncated = whole.subarray(0, whole.length - missing)
    const [path] = await initialize(['truncated.wav'], truncated)
    const output = join(audio, 'rejected.wav')
    await expect(writeWaveMetadata(path, output, edited)).rejects.toThrow(/Invalid WAV chunk/)
    expect(await readFile(path)).toEqual(truncated)
  }
)

it('rolls back every channel and the catalog when publication of a later split channel fails', async () => {
  const paths = await initialize(['Pair.L.wav', 'Pair.R.wav'])
  const original = await Promise.all(paths.map((path) => readFile(path)))
  const snapshot = await readEditableMetadata(catalog!, recovery, paths[0])
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (String(from).includes(sep + 'after' + sep) && String(to) === paths[1])
      throw Object.assign(new Error('Publication failed'), { code: 'EIO' })
    return actual.rename(from, to)
  })
  await expect(
    saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  ).rejects.toThrow('Publication failed')
  for (const [index, path] of paths.entries()) expect(await readFile(path)).toEqual(original[index])
  expect(database.countMatchingSounds(catalog!.db, { query: 'New source' })).toBe(0)
  expect(database.countMatchingSounds(catalog!.db, { query: 'Old source' })).toBe(1)
  expect(await readdir(recovery)).toEqual([])
  expect((await readdir(audio)).sort()).toEqual(['Pair.L.wav', 'Pair.R.wav'])
})

it('restores original files and catalog values when the catalog update fails after file replacement', async () => {
  const [path] = await initialize()
  catalog!.db.exec(
    "UPDATE sounds SET category='Local choice', subcategory='Keep local', category_manual=1, popularity=31, matched_terms='[\"keep\"]'"
  )
  const priorState = database.getSoundStates(catalog!.db, [path])
  const bytes = await readFile(path)
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  vi.spyOn(database, 'updateEmbeddedMetadata').mockImplementationOnce(() => {
    throw Error('Catalog unavailable')
  })
  await expect(
    saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
  ).rejects.toThrow('Catalog unavailable')
  expect(await readFile(path)).toEqual(bytes)
  expect(database.getSoundByPath(catalog!.db, path)?.metadata?.library).toBe('Old library')
  expect(database.getSoundStates(catalog!.db, [path])).toEqual(priorState)
  expect(database.getSoundByPath(catalog!.db, path)?.popularity).toBe(31)
})

it('recovers an interrupted split edit from its durable journal before reopening the editor', async () => {
  const paths = await initialize(['Pair.L.wav', 'Pair.R.wav'])
  const original = await Promise.all(paths.map((path) => readFile(path)))
  const id = randomUUID(),
    stage = join(audio, '.slip-metadata-' + id)
  await mkdir(stage)
  await mkdir(join(stage, 'before'))
  await mkdir(join(stage, 'after'))
  await mkdir(recovery)
  const files: { name: string; before: string; after: string }[] = []
  const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  for (const [index, path] of paths.entries()) {
    const name = basename(path),
      before = join(stage, 'before', name),
      after = join(stage, 'after', name)
    await copyFile(path, before)
    await writeWaveMetadata(before, after, edited)
    files.push({ name, before: hash(original[index]), after: hash(await readFile(after)) })
  }
  await writeFile(
    join(recovery, id + '.json'),
    JSON.stringify({
      schema: 1,
      id,
      catalog: catalog!.filename,
      folder: relative(audio, audio),
      identity: (await sourceIdentity(audio)).key,
      state: 'prepared',
      files,
      states: database
        .getSoundStates(catalog!.db, paths)
        .map(({ path, ...state }) => ({ ...state, name: basename(path) }))
    })
  )
  await fs.rename(join(stage, 'after', basename(paths[0])), paths[0])
  const reopened = await readEditableMetadata(catalog!, recovery, paths[0])
  expect(reopened.fields.library).toBe('Old library')
  for (const [index, path] of paths.entries()) expect(await readFile(path)).toEqual(original[index])
  expect(await readdir(recovery)).toEqual([])
})

it('refuses read-only media and indexed paths outside the library without changing their contents', async () => {
  const [path] = await initialize()
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  const bytes = await readFile(path)
  await chmod(path, 0o444)
  try {
    await expect(
      saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited })
    ).rejects.toThrow()
  } finally {
    await chmod(path, 0o644)
  }
  expect(await readFile(path)).toEqual(bytes)
  const outside = join(root, 'outside.wav')
  await writeFile(outside, bytes)
  catalog!.db.prepare('INSERT INTO sounds(path,filename) VALUES(?,?)').run(outside, 'outside.wav')
  await expect(readEditableMetadata(catalog!, recovery, outside)).rejects.toThrow(
    'inside this local library'
  )
  expect(await readFile(outside)).toEqual(bytes)
})

it('removes interrupted preparation copies without touching originals', async () => {
  const [path] = await initialize()
  const original = await readFile(path)
  const id = randomUUID(),
    stage = join(audio, '.slip-metadata-' + id)
  await mkdir(stage)
  await mkdir(recovery)
  await writeFile(join(stage, 'partial-copy'), 'unfinished metadata preparation')
  await writeFile(
    join(recovery, id + '.json'),
    JSON.stringify({
      schema: 1,
      id,
      catalog: catalog!.filename,
      folder: '',
      identity: (await sourceIdentity(audio)).key,
      state: 'staging',
      files: [],
      states: []
    })
  )
  await recoverMetadataEdits(catalog!, recovery)
  expect(await readFile(path)).toEqual(original)
  expect(await readdir(recovery)).toEqual([])
  expect(await readdir(audio)).toEqual(['sound.wav'])
})

it('finishes committed cleanup and refreshes the catalog without reverting saved metadata', async () => {
  const [path] = await initialize()
  const before = await readFile(path),
    id = randomUUID()
  const stage = join(audio, '.slip-metadata-' + id)
  await mkdir(stage)
  await mkdir(recovery)
  const after = join(stage, 'after.wav')
  await writeWaveMetadata(path, after, edited)
  const output = await readFile(after)
  await fs.rename(after, path)
  const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  await writeFile(
    join(recovery, id + '.json'),
    JSON.stringify({
      schema: 1,
      id,
      catalog: catalog!.filename,
      folder: '',
      identity: (await sourceIdentity(audio)).key,
      state: 'committed',
      files: [{ name: basename(path), before: hash(before), after: hash(output) }],
      states: database
        .getSoundStates(catalog!.db, [path])
        .map(({ path, ...state }) => ({ ...state, name: basename(path) }))
    })
  )
  await recoverMetadataEdits(catalog!, recovery)
  expect(await readFile(path)).toEqual(output)
  expect(database.getSoundByPath(catalog!.db, path)?.metadata?.library).toBe(edited.library)
  expect(await readdir(recovery)).toEqual([])
})

it('rejects a recovery directory outside the active library', async () => {
  await initialize()
  const outside = join(root, 'outside'),
    id = randomUUID()
  const stage = join(outside, '.slip-metadata-' + id)
  await mkdir(outside)
  await mkdir(stage)
  await mkdir(recovery)
  const keep = join(stage, 'keep')
  await writeFile(keep, 'Do not delete')
  await writeFile(
    join(recovery, id + '.json'),
    JSON.stringify({
      schema: 1,
      id,
      catalog: catalog!.filename,
      folder: '../outside',
      identity: (await sourceIdentity(outside)).key,
      state: 'staging',
      files: [],
      states: []
    })
  )
  await expect(recoverMetadataEdits(catalog!, recovery)).rejects.toThrow(
    'Invalid metadata recovery'
  )
  expect(await readFile(keep, 'utf8')).toBe('Do not delete')
})

it.each([1, 2, 6])(
  'renames a %i-file sound with metadata changes while preserving audio, IDs and Popularity',
  async (count) => {
    const names =
      count === 1
        ? ['Old.wav']
        : (count === 2 ? ['L', 'R'] : ['L', 'R', 'C', 'LFE', 'Ls', 'Rs']).map(
            (label) => `Old.${label}.wav`
          )
    const paths = await initialize(names)
    catalog!.db.exec('UPDATE sounds SET popularity=47')
    const original = await readFile(paths[0])
    const snapshot = await readEditableMetadata(catalog!, recovery, paths[0])
    const id = database.getSoundByPath(catalog!.db, paths[0])!.id
    const syncPoint = await saveSyncPoint(catalog!.db, id, paths[0], 0)
    const saved = await saveEditableMetadata(catalog!, recovery, {
      ...snapshot,
      fields: edited,
      filenameStem: 'New001'
    })
    expect(saved.id).toBe(id)
    expect(saved.popularity).toBe(47)
    expect(saved.syncPoint).toEqual(syncPoint)
    expect(await savedSyncPoint(catalog!.db, saved.path)).toEqual(syncPoint)
    expect(saved.filename).toBe('New001.wav')
    expect(saved.path).toBe(join(audio, count === 1 ? 'New001.wav' : 'New001.L.wav'))
    for (const old of paths) await expect(fs.stat(old)).rejects.toMatchObject({ code: 'ENOENT' })
    for (const path of (await readdir(audio)).map((name) => join(audio, name)))
      expect(chunks(await readFile(path)).get('data')).toEqual(chunks(original).get('data'))
    expect((await readEditableMetadata(catalog!, recovery, saved.path)).fields).toEqual(edited)
    await reindexFolder(catalog!.db, audio)
    expect(database.getSoundByPath(catalog!.db, saved.path)).toMatchObject({
      id,
      popularity: 47,
      syncPoint,
      channels: count === 1 ? 1 : count
    })
    expect(await readdir(recovery)).toEqual([])
  }
)

it('does a filename-only edit without changing any embedded metadata or local category overrides', async () => {
  const [path] = await initialize(['Original.wav'])
  const bytes = await readFile(path)
  catalog!.db.exec("UPDATE sounds SET category='Local category',category_manual=1,popularity=17")
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  const saved = await saveEditableMetadata(catalog!, recovery, {
    ...snapshot,
    fields: snapshot.fields,
    filenameStem: 'Renamed'
  })
  expect(await readFile(saved.path)).toEqual(bytes)
  expect(saved).toMatchObject({ category: 'Local category', category_manual: true, popularity: 17 })
})

it('restores split names and the catalog if publishing a later renamed channel fails', async () => {
  const paths = await initialize(['Pair.L.wav', 'Pair.R.wav'])
  const bytes = await readFile(paths[0])
  const snapshot = await readEditableMetadata(catalog!, recovery, paths[0])
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.link).mockImplementation(async (from, to) => {
    if (String(to) === join(audio, 'New.R.wav'))
      throw Object.assign(new Error('Rename publication failed'), { code: 'EIO' })
    return actual.link(from, to)
  })
  await expect(
    saveEditableMetadata(catalog!, recovery, { ...snapshot, fields: edited, filenameStem: 'New' })
  ).rejects.toThrow('Rename publication failed')
  expect((await readdir(audio)).sort()).toEqual(['Pair.L.wav', 'Pair.R.wav'])
  for (const path of paths) expect(await readFile(path)).toEqual(bytes)
  expect(database.getSoundByPath(catalog!.db, paths[0])?.filename).toBe('Pair.wav')
  expect(await readdir(recovery)).toEqual([])
})

it('never overwrites an outside file that appears between rename preflight and publication', async () => {
  const [path] = await initialize(['Original.wav'])
  const snapshot = await readEditableMetadata(catalog!, recovery, path)
  const bytes = await readFile(path),
    target = join(audio, 'Occupied.wav')
  vi.mocked(fs.link).mockImplementationOnce(async () => {
    await writeFile(target, 'Outside data')
    throw Object.assign(new Error('Destination exists'), { code: 'EEXIST' })
  })
  await expect(
    saveEditableMetadata(catalog!, recovery, {
      ...snapshot,
      fields: edited,
      filenameStem: 'Occupied'
    })
  ).rejects.toThrow('Destination exists')
  expect(await readFile(path)).toEqual(bytes)
  expect(await readFile(target, 'utf8')).toBe('Outside data')
})

async function makeBatch(
  paths: string[],
  sortBy = 'filename',
  sortDir = 'asc'
): Promise<MetadataBatch> {
  batch = await MetadataBatch.create(randomUUID(), catalog!, join(root, 'drafts'), recovery)
  const ids = paths.map((path) => database.getSoundByPath(catalog!.db, path)!.id)
  await batch.prepare(catalog!, ids, sortBy, sortDir)
  return batch
}

it('previews in the frozen library sort order without writing files and saves exact numbered metadata', async () => {
  const paths = await initialize(['B.wav', 'A.wav'])
  const originals = await Promise.all(paths.map((path) => readFile(path)))
  const draft = await makeBatch(paths)
  await draft.preview(catalog!, [
    { kind: 'set', field: 'source', value: 'SRC' },
    { kind: 'number', field: 'source', start: 0, width: 3 }
  ])
  const preview = draft.page()
  expect(preview.rows.map((row) => row.filename)).toEqual(['A.wav', 'B.wav'])
  expect(preview.rows.map((row) => row.after.source)).toEqual(['SRC000', 'SRC001'])
  expect(preview.status).toMatchObject({ changed: 2, errors: 0, saved: 0 })
  for (const [index, path] of paths.entries())
    expect(await readFile(path)).toEqual(originals[index])
  expect(await draft.save(catalog!)).toMatchObject({ phase: 'complete', saved: 2 })
  expect((await readEditableMetadata(catalog!, recovery, join(audio, 'A.wav'))).fields.source).toBe(
    'SRC000'
  )
  expect((await readEditableMetadata(catalog!, recovery, join(audio, 'B.wav'))).fields.source).toBe(
    'SRC001'
  )
})

it('keeps similarity display order for batch numbering instead of replacing it with a filename sort', async () => {
  const paths = await initialize(['B.wav', 'A.wav'])
  batch = await MetadataBatch.create(randomUUID(), catalog!, join(root, 'drafts'), recovery)
  const ids = paths.map(path => database.getSoundByPath(catalog!.db, path)!.id)
  await batch.prepare(catalog!, ids, 'filename', 'asc', undefined, true)
  await batch.preview(catalog!, [
    { kind: 'set', field: 'source', value: 'SRC' },
    { kind: 'number', field: 'source', start: 0, width: 3 }
  ])
  expect(batch.page().rows.map(row => row.filename)).toEqual(['B.wav', 'A.wav'])
  expect(batch.page().rows.map(row => row.after.source)).toEqual(['SRC000', 'SRC001'])
  await batch.save(catalog!)
  expect((await readEditableMetadata(catalog!, recovery, paths[0])).fields.source).toBe('SRC000')
  expect((await readEditableMetadata(catalog!, recovery, paths[1])).fields.source).toBe('SRC001')
})

it('replays undo/reset from originals and blocks duplicate destinations before Save', async () => {
  const paths = await initialize(['A.wav', 'B.wav'])
  const bytes = await readFile(paths[0])
  const draft = await makeBatch(paths)
  await draft.preview(catalog!, [
    { kind: 'text', field: 'library', value: '_suffix', mode: 'append' }
  ])
  expect(draft.page().rows[0].after.library).toBe('Old library_suffix')
  await draft.preview(catalog!, [])
  expect(draft.status().changed).toBe(0)
  expect(draft.page().rows[0].after.library).toBe('Old library')
  await draft.preview(catalog!, [{ kind: 'set', field: 'filename', value: 'Same' }])
  expect(draft.status().errors).toBe(2)
  await expect(draft.save(catalog!)).rejects.toThrow('resolve every error')
  for (const path of paths) expect(await readFile(path)).toEqual(bytes)
})

it('renames batch files as previewed and blocks a late collision without changing any pending sound', async () => {
  const paths = await initialize(['A.wav', 'B.wav'])
  const original = await readFile(paths[0])
  const draft = await makeBatch(paths)
  await draft.preview(catalog!, [
    { kind: 'set', field: 'filename', value: 'Room' },
    { kind: 'number', field: 'filename', start: 1, width: 3 }
  ])
  await writeFile(join(audio, 'Room001.wav'), 'Outside data')
  expect(await draft.save(catalog!)).toMatchObject({ saved: 0, errors: 1, phase: 'ready' })
  for (const path of paths) expect(await readFile(path)).toEqual(original)
  await fs.unlink(join(audio, 'Room001.wav'))
  await draft.preview(catalog!, [
    { kind: 'set', field: 'filename', value: 'Room' },
    { kind: 'number', field: 'filename', start: 1, width: 3 }
  ])
  expect(await draft.save(catalog!)).toMatchObject({ phase: 'complete', saved: 2 })
  expect((await readdir(audio)).sort()).toEqual(['Room001.wav', 'Room002.wav'])
  for (const name of await readdir(audio))
    expect(await readFile(join(audio, name))).toEqual(original)
})

it('rejects changed source versions across the whole pending batch before writing any file', async () => {
  const paths = await initialize(['A.wav', 'B.wav'])
  const first = await readFile(paths[0]),
    second = Buffer.from(await readFile(paths[1]))
  const draft = await makeBatch(paths)
  await draft.preview(catalog!, [{ kind: 'set', field: 'library', value: 'Changed' }])
  second[second.length - 2] ^= 1
  await writeFile(paths[1], second)
  expect(await draft.save(catalog!)).toMatchObject({ phase: 'ready', saved: 0, errors: 1 })
  expect(await readFile(paths[0])).toEqual(first)
  expect(await readFile(paths[1])).toEqual(second)
})

it('reports a stopped batch precisely, keeps completed changes, and restores the failing sound', async () => {
  const paths = await initialize(['A.wav', 'B.wav'])
  const original = await readFile(paths[1])
  const draft = await makeBatch(paths)
  await draft.preview(catalog!, [
    { kind: 'set', field: 'filename', value: 'Room' },
    { kind: 'number', field: 'filename', start: 1, width: 3 }
  ])
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.link).mockImplementation(async (from, to) => {
    if (String(to) === join(audio, 'Room002.wav'))
      throw Object.assign(new Error('Disk error'), { code: 'EIO' })
    return actual.link(from, to)
  })
  const result = await draft.save(catalog!)
  expect(result).toMatchObject({ phase: 'stopped', saved: 1, errors: 1 })
  expect(draft.page().rows.map((row) => row.saved)).toEqual([true, false])
  expect(await readFile(join(audio, 'Room001.wav'))).toEqual(original)
  expect(await readFile(paths[1])).toEqual(original)
  expect((await readdir(audio)).sort()).toEqual(['B.wav', 'Room001.wav'])
})

it('stops after the current sound without beginning the next one', async () => {
  const paths = await initialize(['A.wav', 'B.wav'])
  const original = await readFile(paths[1])
  const draft = await makeBatch(paths)
  await draft.preview(catalog!, [{ kind: 'set', field: 'source', value: 'Stop test' }])
  const result = await draft.save(catalog!, () => draft.cancel())
  expect(result).toMatchObject({ phase: 'stopped', saved: 1, errors: 0 })
  expect((await readEditableMetadata(catalog!, recovery, paths[0])).fields.source).toBe('Stop test')
  expect(await readFile(paths[1])).toEqual(original)
  expect(await draft.save(catalog!)).toMatchObject({ phase: 'complete', saved: 2 })
})

it('pages a complete selection without exposing only its first loaded results', async () => {
  const paths = await initialize(
    Array.from({ length: 205 }, (_, index) => `Sound_${String(index).padStart(3, '0')}.wav`),
    wave({ plain: true })
  )
  const draft = await makeBatch(paths.reverse())
  const first = draft.page(0),
    last = draft.page(200)
  expect(first).toMatchObject({ count: 205, status: { total: 205 } })
  expect(first.rows).toHaveLength(100)
  expect(last.rows).toHaveLength(5)
  expect(last.rows.at(-1)?.filename).toBe('Sound_204.wav')
  expect(await readFile(paths[0])).toEqual(wave({ plain: true }))
}, 20000)

it('publishes renamed files safely on filesystems without hard links', async () => {
  const [path] = await initialize()
  const bytes = await readFile(path),
    snapshot = await readEditableMetadata(catalog!, recovery, path)
  vi.mocked(fs.link).mockRejectedValue(
    Object.assign(new Error('No hard links'), { code: 'ENOTSUP' })
  )
  const saved = await saveEditableMetadata(catalog!, recovery, {
    ...snapshot,
    fields: snapshot.fields,
    filenameStem: 'Copied safely'
  })
  expect(await readFile(saved.path)).toEqual(bytes)
  await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('restores old split paths and IDs after an interrupted rename with an already updated catalog', async () => {
  const paths = await initialize(['Pair.L.wav', 'Pair.R.wav'])
  const originals = await Promise.all(paths.map((path) => readFile(path)))
  const states = database
    .getSoundStates(catalog!.db, paths)
    .map(({ path, ...state }) => ({ ...state, name: basename(path) }))
  const id = randomUUID(),
    stage = join(audio, '.slip-metadata-' + id)
  await mkdir(stage)
  await mkdir(join(stage, 'before'))
  await mkdir(join(stage, 'after'))
  await mkdir(recovery)
  const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  const files: {
    name: string
    target: string
    soundId: number
    before: string
    after: string
    published: boolean
  }[] = []
  const mappings: { id: number; from: string; to: string }[] = []
  for (const [index, path] of paths.entries()) {
    const name = basename(path),
      target = name.replace('Pair', 'Renamed')
    const before = join(stage, 'before', name),
      after = join(stage, 'after', name)
    await copyFile(path, before)
    await writeWaveMetadata(before, after, edited)
    const soundId = Number(catalog!.db.prepare('SELECT id FROM sounds WHERE path=?').get(path)!.id)
    files.push({
      name,
      target,
      soundId,
      before: hash(originals[index]),
      after: hash(await readFile(after)),
      published: true
    })
    mappings.push({ id: soundId, from: path, to: join(audio, target) })
    await fs.rename(after, join(audio, target))
    await fs.unlink(path)
  }
  database.renameCatalogMetadataPaths(catalog!.db, mappings)
  await writeFile(
    join(recovery, id + '.json'),
    JSON.stringify({
      schema: 1,
      id,
      catalog: catalog!.filename,
      folder: '',
      identity: (await sourceIdentity(audio)).key,
      state: 'prepared',
      files,
      states
    })
  )
  await recoverMetadataEdits(catalog!, recovery)
  for (const [index, path] of paths.entries())
    expect(await readFile(path)).toEqual(originals[index])
  expect(database.getSoundByPath(catalog!.db, paths[0])?.id).toBe(mappings[0].id)
  expect((await readdir(audio)).sort()).toEqual(['Pair.L.wav', 'Pair.R.wav'])
  expect(await readdir(recovery)).toEqual([])
})

it('supports a case-only rename on a case-insensitive filesystem', async (context) => {
  const [path] = await initialize(['Original.wav'])
  const target = join(audio, 'ORIGINAL.wav')
  if (!(await fs.stat(target).catch(() => undefined))) {
    context.skip()
    return
  }
  const bytes = await readFile(path),
    snapshot = await readEditableMetadata(catalog!, recovery, path)
  const saved = await saveEditableMetadata(catalog!, recovery, {
    ...snapshot,
    fields: snapshot.fields,
    filenameStem: 'ORIGINAL'
  })
  expect(saved.path).toBe(target)
  expect(await readFile(target)).toEqual(bytes)
  expect(await readdir(audio)).toEqual(['ORIGINAL.wav'])
})
