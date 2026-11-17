import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { activateCatalog, catalogOnline, catalogView, listCatalogs, reconnectCatalog } from './catalogs'
import { countMatchingSounds, searchSounds, setFavorite } from './db'
import { reindexFolder } from './indexer'

function chunk(name: string, content: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(name)
  head.writeUInt32LE(content.length, 4)
  return Buffer.concat([head, content, Buffer.alloc(content.length % 2)])
}

function wave(xml: string): Buffer {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1, 0)
  fmt.writeUInt16LE(2, 2)
  fmt.writeUInt32LE(48000, 4)
  fmt.writeUInt32LE(192000, 8)
  fmt.writeUInt16LE(4, 12)
  fmt.writeUInt16LE(16, 14)
  const bext = Buffer.alloc(602)
  bext.write('Détonation synthétique', 0, 'utf8')
  bext.write('Studio exemple', 256)
  bext.writeBigUInt64LE(9007199254740993n, 338)
  const chunks = Buffer.concat([
    chunk('fmt ', fmt), chunk('bext', bext), chunk('data', Buffer.alloc(192000)),
    chunk('iXML', Buffer.from(xml))
  ])
  const header = Buffer.from('RIFF\0\0\0\0WAVE')
  header.writeUInt32LE(chunks.length + 4, 4)
  return Buffer.concat([header, chunks])
}

const xml = '<BWFXML><PROJECT>Film A</PROJECT><SCENE>42</SCENE><TAKE>7</TAKE><TRACK_LIST><TRACK><NAME>Boom</NAME></TRACK></TRACK_LIST></BWFXML>'
let temp: string
let root: string
let storage: string

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'phase1-catalog-')))
  root = join(temp, 'media')
  storage = join(temp, 'local')
  await mkdir(root)
})

afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

describe('local professional catalogs', () => {
  it.skipIf(process.platform !== 'darwin')('recognizes a catalog when macOS rounds its creation time', async () => {
    const catalog = await activateCatalog(storage, root)
    try {
      const [device, inode, birthTime] = catalog.source.identity.split(':')
      expect(await catalogOnline({
        ...catalog.source, identity: `${device}:${inode}:${BigInt(birthTime) + 71n}`
      })).toBe(true)
      expect(await catalogOnline({
        ...catalog.source, identity: `${device}:${BigInt(inode) + 1n}:${birthTime}`
      })).toBe(false)
    } finally {
      catalog.db.close()
    }
  })

  it('reads bounded BWF and iXML metadata, validates UCS, and combines search filters', async () => {
    const file = join(root, 'WOODHndl_fixture.bwf')
    const bytes = wave(xml)
    await writeFile(file, bytes)
    const catalog = await activateCatalog(storage, root)
    try {
      const scan = await reindexFolder(catalog.db, root)
      expect(scan).toMatchObject({ complete: true, fileCount: 1 })
      const params = { query: 'détonation boom', catId: 'woodhndl', project: 'film a', scene: '42', sampleRate: 48000, channels: 2 }
      expect(countMatchingSounds(catalog.db, params)).toBe(1)
      expect(searchSounds(catalog.db, params)[0]).toMatchObject({
        channels: 2, duration: 1, metadata: {
          bwf: { description: 'Détonation synthétique', timeReference: '9007199254740993' },
          ixml: { project: 'Film A', tracks: ['Boom'] },
          ucs: { catId: 'WOODHndl', category: 'WOOD', subcategory: 'HANDLE' }
        }
      })
      expect(searchSounds(catalog.db, { ...params, sampleRate: 96000 })).toEqual([])
      expect((await readFile(file)).equals(bytes)).toBe(true)
      expect(await readdir(root)).toEqual(['WOODHndl_fixture.bwf'])
      expect(listCatalogs(storage)).toEqual([expect.objectContaining({ folder: root })])
    } finally {
      catalog.db.close()
    }
  })

  it('preserves identity and edits across incomplete scans, disappearance, and remapping', async () => {
    const subtree = join(root, 'subtree')
    const file = join(subtree, 'sound.wav')
    await mkdir(subtree)
    await writeFile(file, wave(xml))
    const catalog = await activateCatalog(storage, root)
    const { db } = catalog
    try {
      const scan = () => reindexFolder(db, catalog.source.folder, undefined, true, catalog.source.identity)
      await scan()
      setFavorite(db, file, true)
      const [before] = searchSounds(db, { query: '' })
      await chmod(subtree, 0)
      try {
        expect(await scan()).toMatchObject({ complete: false, errors: 1 })
        expect(searchSounds(db, { query: '' })[0]).toMatchObject({ id: before.id, favorite: true, missing: false })
      } finally {
        await chmod(subtree, 0o700)
      }
      await unlink(file)
      expect(await scan()).toMatchObject({ complete: true, fileCount: 0 })
      expect(searchSounds(db, { query: '', availableOnly: true })).toEqual([])
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({ id: before.id, favorite: true, missing: true })
      await writeFile(file, wave(xml))
      await scan()
      const moved = join(temp, 'renamed-media')
      await rename(root, moved)
      expect(await catalogView(catalog)).toMatchObject({ online: false, count: 1 })
      const offline = await activateCatalog(storage, root)
      try {
        expect(searchSounds(offline.db, { query: 'film' })).toHaveLength(1)
      } finally {
        offline.db.close()
      }
      await reconnectCatalog(storage, catalog, moved)
      await scan()
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({
        id: before.id, favorite: true, missing: false, path: join(moved, 'subtree', 'sound.wav')
      })
      expect(listCatalogs(storage)[0].folder).toBe(moved)
    } finally {
      db.close()
    }
  })

  it('keeps separate catalogs and ignores XML declarations for entities', async () => {
    const another = join(temp, 'another')
    await mkdir(another)
    await writeFile(join(root, 'NOTaCatID_test.wav'), wave('<!DOCTYPE BWFXML [<!ENTITY e "bad">]><BWFXML><PROJECT>&e;</PROJECT></BWFXML>'))
    const a = await activateCatalog(storage, root)
    const b = await activateCatalog(storage, another)
    try {
      await reindexFolder(a.db, root)
      expect(searchSounds(a.db, { query: '' })[0].metadata).not.toHaveProperty('ixml')
      expect(searchSounds(a.db, { query: '' })[0].metadata).not.toHaveProperty('ucs')
      expect(searchSounds(b.db, { query: '' })).toEqual([])
      expect(listCatalogs(storage)).toHaveLength(2)
      await expect(reconnectCatalog(storage, a, another)).rejects.toThrow('different local catalog')
    } finally {
      a.db.close()
      b.db.close()
    }
  })
})
