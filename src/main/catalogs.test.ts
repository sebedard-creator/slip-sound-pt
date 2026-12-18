import * as volumes from './catalogVolume'
import { spawnSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  opendir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  activateCatalog,
  catalogOnline,
  catalogView,
  deleteCatalog,
  hideCatalog,
  listCatalogs,
  reconnectCatalog
} from './catalogs'
import {
  clearCategories,
  clearCategory,
  countMatchingSounds,
  getCategoryFacets,
  openDatabase,
  searchSounds,
  setCategory
} from './db'
import { LibraryUpdate, libraryOfflineReason, reindexFolder } from './indexer'
import { similarityCachePath, similarityIndexPath } from './similarityCache'

vi.mock('./catalogReaders', () => ({
  readCatalog: async (filename: string, query: { folder: string }) => {
    const { openDatabase } = await import('./db')
    const prepared = openDatabase(query.folder, filename)
    prepared.close()
    return true
  }
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, opendir: vi.fn(actual.opendir) }
})

function chunk(name: string, content: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(name)
  head.writeUInt32LE(content.length, 4)
  return Buffer.concat([head, content, Buffer.alloc(content.length % 2)])
}

function wave(
  xml: string | Buffer,
  description: string | null = 'Détonation synthétique',
  extraChunks: Buffer[] = [],
  channels = 2
): Buffer {
  const byteRate = 48000 * channels * 2
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1, 0)
  fmt.writeUInt16LE(channels, 2)
  fmt.writeUInt32LE(48000, 4)
  fmt.writeUInt32LE(byteRate, 8)
  fmt.writeUInt16LE(channels * 2, 12)
  fmt.writeUInt16LE(16, 14)
  const bext = Buffer.alloc(602)
  bext.write(description ?? '', 0, 'utf8')
  bext.write('Studio exemple', 256)
  bext.writeBigUInt64LE(9007199254740993n, 338)
  const chunks = Buffer.concat([
    chunk('fmt ', fmt),
    ...(description === null ? [] : [chunk('bext', bext)]),
    chunk('data', Buffer.alloc(byteRate)),
    chunk('iXML', Buffer.from(xml)),
    ...extraChunks
  ])
  const header = Buffer.from('RIFF\0\0\0\0WAVE')
  header.writeUInt32LE(chunks.length + 4, 4)
  return Buffer.concat([header, chunks])
}

const xml =
  '<BWFXML><PROJECT>Film A</PROJECT><SCENE>42</SCENE><TAKE>7</TAKE><TRACK_LIST><TRACK><NAME>Boom</NAME></TRACK></TRACK_LIST></BWFXML>'

function info(library: string, source: string, encoding: BufferEncoding = 'utf8'): Buffer {
  return chunk(
    'LIST',
    Buffer.concat([
      Buffer.from('INFO'),
      chunk('IPRD', Buffer.from(library + '\0', encoding)),
      chunk('ISRC', Buffer.from(source + '\0', encoding))
    ])
  )
}

function sndm(library: string, category?: string): Buffer {
  const tags = [['\u00a9alb', library], ...(category ? [['\u00a9gen', category]] : [])]
  return chunk(
    'SNDM',
    Buffer.concat(
      tags.map(([key, text]) => {
        const value = Buffer.from(text)
        const tag = Buffer.alloc(12)
        tag.writeUInt32BE(12 + value.length, 0)
        tag.write(key, 4, 'latin1')
        tag.writeUInt16BE(value.length, 8)
        return Buffer.concat([tag, value])
      })
    )
  )
}

const libraryXml = (library: string, source: string): string =>
  `<BWFXML><USER><LIBRARY>${library}</LIBRARY><SOURCE>${source}</SOURCE></USER></BWFXML>`
let temp: string
let root: string
let storage: string
let similarityRoot: string

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'phase1-catalog-')))
  root = join(temp, 'media')
  storage = join(temp, 'local')
  similarityRoot = join(temp, 'similarity')
  await mkdir(root)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(temp, { recursive: true, force: true })
})

describe('local professional catalogs', () => {
  it('reads only the volume UUID from diskutil, rejecting missing or invalid IDs', () => {
    const uuid = '01234567-89ab-cdef-0123-456789abcdef'
    const plist = '<key>DiskUUID</key><string>' + uuid + '</string>'
    expect(volumes.parseVolumeUUID(plist)).toBeUndefined()
    expect(volumes.parseVolumeUUID('<key>VolumeUUID</key><string>00000000-0000-0000-0000-000000000000</string>')).toBeUndefined()
    expect(volumes.parseVolumeUUID(plist + '<key>VolumeUUID</key>\n<string>' + uuid + '</string>')).toBe(uuid.toUpperCase())
  })

  it('adopts an existing catalog then recognizes a new device number without scanning or changing sounds', async () => {
    await writeFile(join(root, 'source.wav'), wave('<BWFXML/>'))
    const first = await activateCatalog(storage, root)
    const identity = first.source.identity
    const uuid = '01234567-89AB-CDEF-0123-456789ABCDEF'
    const probe = vi.spyOn(volumes, 'mountedVolume').mockResolvedValue({ uuid, identity })
    const old = identity.replace(/^\d+/, n => String(BigInt(n) + 1n))
    const rows = (catalog: typeof first) => catalog.db.prepare('SELECT * FROM sounds').all()
    const progress = (catalog: typeof first) => JSON.parse(String(catalog.db.prepare(
      "SELECT value FROM settings WHERE key='library-update'").get()?.value))
    await reindexFolder(first.db, root)
    first.db.exec('UPDATE sounds SET popularity=42, sync_point_sample=1234')
    const sounds = rows(first)
    const saved = progress(first)
    first.db.close()
    const migrated = await activateCatalog(storage, root)
    try {
      expect(migrated.db.prepare("SELECT value FROM settings WHERE key='volume-uuid'").get()?.value).toBe(uuid)
      expect(rows(migrated)).toEqual(sounds)
      expect(progress(migrated)).toEqual(saved)
      migrated.db.prepare('UPDATE catalog_source SET identity=?').run(old)
      migrated.db.prepare("UPDATE settings SET value=? WHERE key='library-update'").run(JSON.stringify({ ...saved, identity: old }))
    } finally { migrated.db.close() }

    for (const observed of [undefined, { uuid: 'other', identity }, { uuid, identity: identity.replace(/:\d+:/, ':999999999999999999999:') }]) {
      probe.mockResolvedValueOnce(observed)
      const offline = await activateCatalog(storage, root)
      try {
        expect(offline.source.identity).toBe(old)
        expect(await catalogOnline(offline.source)).toBe(false)
        expect(rows(offline)).toEqual(sounds)
      } finally { offline.db.close() }
    }
    const restored = await activateCatalog(storage, root)
    try {
      expect(restored.source.identity).toBe(identity)
      expect(restored.source.cacheIdentity).toBe(old)
      const diagnostic = restored.db.prepare("SELECT value FROM settings WHERE key='last-volume-change'").get()
      expect(JSON.parse(String(diagnostic?.value))).toMatchObject({ changed: ['device number'], uuidMatched: true })
      expect(await catalogOnline(restored.source)).toBe(true)
      expect(await reconnectCatalog(storage, restored, root)).toBe('recognized')
      expect(rows(restored)).toEqual(sounds)
      expect(progress(restored)).toEqual(saved)
      expect(restored.filename).toBe(first.filename)
    } finally { restored.db.close() }
  })

  it('does not accept a different volume even if the OS reused all three identifiers', async () => {
    const catalog = await activateCatalog(storage, root)
    const identity = catalog.source.identity
    catalog.db.exec("INSERT INTO settings VALUES('volume-uuid','original')")
    catalog.db.close()
    vi.spyOn(volumes, 'mountedVolume').mockResolvedValue({ uuid: 'replacement', identity })
    await expect(activateCatalog(storage, root)).rejects.toThrow('different volume')
  })

  it('recovers the saved folder after a writer dies with an uncommitted transaction', async () => {
    const first = await activateCatalog(storage, root)
    const { filename, source } = first
    first.db.close()
    const writer = spawnSync(process.execPath, ['-e', `
      const db = new (require('node:sqlite').DatabaseSync)(process.argv[1])
      db.exec("UPDATE catalog_source SET opened_at = opened_at + 1")
      db.exec("BEGIN IMMEDIATE; UPDATE catalog_source SET identity = 'uncommitted'")
      require('node:fs').writeSync(1, 'ready')
      process.kill(process.pid, 'SIGKILL')
    `, filename], { encoding: 'utf8', timeout: 10000 })
    expect(writer.stdout).toBe('ready')
    expect(writer.error).toBeUndefined()
    expect(writer.status).not.toBe(0)
    expect(listCatalogs(storage)).toEqual([{ folder: root, openedAt: source.openedAt + 1 }])
    const reopened = await activateCatalog(storage, root)
    try {
      expect(reopened.source.identity).toBe(source.identity)
      expect(await catalogOnline(reopened.source)).toBe(true)
    } finally { reopened.db.close() }
  })

  it('can report Offline with all media unchanged after only a device number mismatch', async () => {
    await writeFile(join(root, 'source.wav'), wave('<BWFXML/>'))
    const first = await activateCatalog(storage, root)
    try {
      await reindexFolder(first.db, root)
      const [device, inode, birth] = first.source.identity.split(':')
      first.db.prepare('UPDATE catalog_source SET identity = ?')
        .run([BigInt(device) + 1n, inode, birth].join(':'))
    } finally { first.db.close() }
    const reopened = await activateCatalog(storage, root)
    try {
      expect(await libraryOfflineReason(reopened.source)).toContain('identity has changed')
      await reconnectCatalog(storage, reopened, root)
      const job = new LibraryUpdate(reopened.db, root, reopened.source.identity, () => {})
      await job.start()
      expect(job.status().progress).toMatchObject({ total: 1, unchanged: 1, updated: 0 })
      expect(await catalogOnline(reopened.source)).toBe(true)
    } finally { reopened.db.close() }
  })

  it('hides a library without deleting its catalog, indexed records, Popularity or audio', async () => {
    const path = join(root, 'source.wav'),
      bytes = wave('<BWFXML/>')
    await writeFile(path, bytes)
    const catalog = await activateCatalog(storage, root)
    await reindexFolder(catalog.db, root)
    catalog.db.exec('UPDATE sounds SET popularity = 37')
    const filename = catalog.filename
    catalog.db.close()
    hideCatalog(storage, root)
    expect(listCatalogs(storage)).toEqual([])
    const reopened = await activateCatalog(storage, root)
    try {
      expect(reopened.filename).toBe(filename)
      expect(searchSounds(reopened.db, { query: '' })[0].popularity).toBe(37)
      expect(await readFile(path)).toEqual(bytes)
    } finally {
      reopened.db.close()
    }
  })

  it('deletes the selected catalog and similarity artifacts, retaining audio and every other library', async () => {
    const path = join(root, 'source.wav'),
      bytes = wave('<BWFXML/>')
    await writeFile(path, bytes)
    const otherRoot = join(temp, 'other-library')
    await mkdir(otherRoot)
    await writeFile(join(otherRoot, 'other.wav'), bytes)
    const catalog = await activateCatalog(storage, root)
    const other = await activateCatalog(storage, otherRoot)
    await reindexFolder(catalog.db, root)
    await reindexFolder(other.db, otherRoot)
    catalog.db.exec('UPDATE sounds SET popularity = 37')
    other.db.exec('UPDATE sounds SET popularity = 91')
    const oldFilename = catalog.filename
    catalog.db.close()
    other.db.close()
    const index = similarityIndexPath(similarityRoot, oldFilename)
    const cache = similarityCachePath(index)
    const otherIndex = similarityIndexPath(similarityRoot, other.filename)
    await mkdir(dirname(index), { recursive: true })
    const partial = cache + '.1.11111111-1111-1111-1111-111111111111.partial'
    for (const artifact of [index, index + '-wal', index + '-shm', cache, partial, otherIndex, similarityCachePath(otherIndex),
      oldFilename + '.duplicates', oldFilename + '.duplicates-wal', oldFilename + '.duplicates-shm']) {
      await writeFile(artifact, 'test artifact')
    }
    await deleteCatalog(storage, root, similarityRoot)
    expect((await readdir(dirname(index))).sort()).toEqual([
      basename(otherIndex), basename(similarityCachePath(otherIndex))
    ])
    expect(
      (await readdir(storage)).filter((name) => name.startsWith(oldFilename.split(/[/\\]/).pop()!))
    ).toEqual([])
    expect(listCatalogs(storage).map((entry) => entry.folder)).toEqual([otherRoot])
    expect(await readFile(path)).toEqual(bytes)
    const retained = await activateCatalog(storage, otherRoot)
    try {
      expect(searchSounds(retained.db, { query: '' })[0].popularity).toBe(91)
    } finally {
      retained.db.close()
    }
    const rebuilt = await activateCatalog(storage, root)
    try {
      expect(rebuilt.filename).not.toBe(oldFilename)
      expect(searchSounds(rebuilt.db, { query: '' })).toEqual([])
      await reindexFolder(rebuilt.db, root)
      expect(searchSounds(rebuilt.db, { query: '' })[0].popularity).toBe(0)
    } finally {
      rebuilt.db.close()
    }
  })

  it('rejects an unknown library path rather than deleting anything from the media folder', async () => {
    const path = join(root, 'source.wav'),
      bytes = wave('<BWFXML/>')
    await writeFile(path, bytes)
    const catalog = await activateCatalog(storage, root)
    const filename = catalog.filename
    catalog.db.close()
    const before = await readFile(filename)
    await expect(deleteCatalog(storage, join(root, '..', 'unregistered'), similarityRoot)).rejects.toThrow(
      'not found'
    )
    expect((await readFile(filename)).equals(before)).toBe(true)
    expect(await readFile(path)).toEqual(bytes)
  })

  it('refuses a non-file SQLite sidecar before removing the catalog', async () => {
    const catalog = await activateCatalog(storage, root)
    const filename = catalog.filename
    catalog.db.close()
    await mkdir(filename + '-wal')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(deleteCatalog(storage, root, similarityRoot)).rejects.toThrow()
      expect((await readFile(filename)).subarray(0, 16).toString()).toBe('SQLite format 3\0')
    } finally {
      warning.mockRestore()
    }
  })

  it('keeps the catalog registered if its similarity files cannot be safely removed', async () => {
    const catalog = await activateCatalog(storage, root)
    catalog.db.close()
    const index = similarityIndexPath(similarityRoot, catalog.filename)
    await mkdir(index, { recursive: true })
    await expect(deleteCatalog(storage, root, similarityRoot)).rejects.toThrow('Invalid similarity index file')
    expect(listCatalogs(storage).map(entry => entry.folder)).toEqual([root])
  })

  it('starts a fresh update after reconnecting a replacement directory at the original path', async () => {
    const path = join(root, 'source.wav')
    await writeFile(path, wave('<BWFXML/>', 'Original'))
    const catalog = await activateCatalog(storage, root)
    try {
      const before = catalog.source.identity
      await reindexFolder(catalog.db, root)
      const row = searchSounds(catalog.db, { query: 'Original' })[0]
      catalog.db.prepare('UPDATE sounds SET popularity=37 WHERE id=?').run(row.id)
      await reconnectCatalog(storage, catalog, root)
      expect(searchSounds(catalog.db, { query: 'Original' })[0].missing).toBe(false)
      await rename(root, join(temp, 'old-media'))
      expect(await libraryOfflineReason(catalog.source)).toContain('not found')
      await mkdir(root)
      await writeFile(path, wave('<BWFXML/>', 'Replacement'))
      expect(await libraryOfflineReason(catalog.source)).toContain('identity has changed')

      await reconnectCatalog(storage, catalog, root)
      expect(catalog.source.identity).not.toBe(before)
      expect(await catalogOnline(catalog.source)).toBe(true)
      expect(await reindexFolder(catalog.db, root, undefined, catalog.source.identity)).toMatchObject({ complete: true, fileCount: 1 })
      expect(searchSounds(catalog.db, { query: 'Replacement' })).toMatchObject([{ id: row.id, popularity: 37, missing: false }])
      expect(searchSounds(catalog.db, { query: 'Original' })).toEqual([])
    } finally {
      catalog.db.close()
    }
  })

  it.skipIf(process.platform !== 'darwin')(
    'recognizes a catalog when macOS rounds its creation time',
    async () => {
      const catalog = await activateCatalog(storage, root)
      try {
        const [device, inode, birthTime] = catalog.source.identity.split(':')
        expect(
          await catalogOnline({
            ...catalog.source,
            identity: `${device}:${inode}:${BigInt(birthTime) + 71n}`
          })
        ).toBe(true)
        expect(
          await catalogOnline({
            ...catalog.source,
            identity: `${device}:${BigInt(inode) + 1n}:${birthTime}`
          })
        ).toBe(false)
      } finally {
        catalog.db.close()
      }
    }
  )

  it('reads bounded BWF and iXML metadata, validates UCS, and combines search filters', async () => {
    const file = join(root, 'WOODHndl_fixture.bwf')
    const bytes = wave(xml.replace('<PROJECT>', '<CATID>WOODHndl</CATID><PROJECT>'))
    await writeFile(file, bytes)
    const catalog = await activateCatalog(storage, root)
    try {
      const scan = await reindexFolder(catalog.db, root)
      expect(scan).toMatchObject({ complete: true, fileCount: 1 })
      const params = {
        query: 'détonation boom',
        catId: 'woodhndl',
        project: 'film a',
        scene: '42',
        sampleRate: 48000,
        channels: 2
      }
      expect(countMatchingSounds(catalog.db, params)).toBe(1)
      expect(searchSounds(catalog.db, params)[0]).toMatchObject({
        channels: 2,
        duration: 1,
        metadata: {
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

  it('filters Poly files by at least three channels, with matching counts and pagination', async () => {
    for (const channels of [1, 2, 3, 6, 8, 12]) {
      await writeFile(join(root, `tone-${channels}.wav`), wave(xml, undefined, [], channels))
    }
    await writeFile(join(root, 'unknown.wav'), Buffer.alloc(44))
    const catalog = await activateCatalog(storage, root)
    try {
      expect(await reindexFolder(catalog.db, root)).toMatchObject({ complete: true, fileCount: 7 })
      const params = { query: '', minChannels: 3, sortBy: 'filename' as const }
      const rows = searchSounds(catalog.db, params)
      expect(rows.map((row) => row.channels).sort((left, right) => left! - right!)).toEqual([
        3, 6, 8, 12
      ])
      expect(countMatchingSounds(catalog.db, params)).toBe(4)
      const pages = [0, 2].flatMap((offset) =>
        searchSounds(catalog.db, { ...params, offset, limit: 2 })
      )
      expect(pages.map((row) => row.id)).toEqual(rows.map((row) => row.id))
      expect(countMatchingSounds(catalog.db, { ...params, query: 'tone 6' })).toBe(1)
      expect(
        searchSounds(catalog.db, { query: '', channels: 1 }).map((row) => row.channels)
      ).toEqual([1])
      expect(
        searchSounds(catalog.db, { query: '', channels: 2 }).map((row) => row.channels)
      ).toEqual([2])
      expect(countMatchingSounds(catalog.db, { query: '' })).toBe(7)
    } finally {
      catalog.db.close()
    }
  })

  it('searches and sorts stored BWF descriptions with stable pages and empty descriptions last', async () => {
    const fixtures = [
      { filename: 'zulu.wav', description: 'Alpha wind' },
      { filename: 'alpha.wav', description: 'zebra wind' },
      { filename: 'beta.wav', description: 'alpha wind' },
      { filename: 'blank.wav', description: '' },
      { filename: 'plain.wav', description: null }
    ]
    for (const fixture of fixtures) {
      await writeFile(join(root, fixture.filename), wave(xml, fixture.description))
    }
    const catalog = await activateCatalog(storage, root)
    try {
      expect(await reindexFolder(catalog.db, root)).toMatchObject({ complete: true, fileCount: 5 })
      const params = { query: '', sortBy: 'description' as const }
      const ascending = searchSounds(catalog.db, { ...params, sortDir: 'asc' })
      expect(ascending.map((row) => row.filename)).toEqual([
        'beta.wav',
        'zulu.wav',
        'alpha.wav',
        'blank.wav',
        'plain.wav'
      ])
      expect(ascending.map((row) => row.metadata?.bwf?.description)).toEqual([
        'alpha wind',
        'Alpha wind',
        'zebra wind',
        '',
        undefined
      ])
      expect(
        searchSounds(catalog.db, { ...params, sortDir: 'desc' }).map((row) => row.filename)
      ).toEqual(['alpha.wav', 'beta.wav', 'zulu.wav', 'blank.wav', 'plain.wav'])
      expect(countMatchingSounds(catalog.db, { query: 'wind' })).toBe(3)
      const paged = [0, 2, 4].flatMap((offset) =>
        searchSounds(catalog.db, { ...params, limit: 2, offset })
      )
      expect(paged.map((row) => row.id)).toEqual(ascending.map((row) => row.id))
      await rename(root, join(temp, 'disconnected-media'))
      expect(await catalogView(catalog)).toMatchObject({ online: false })
      expect(
        searchSounds(catalog.db, { ...params, query: 'wind' }).map((row) => row.filename)
      ).toEqual(['beta.wav', 'zulu.wav', 'alpha.wav'])
    } finally {
      catalog.db.close()
    }
  })

  it.each([
    {
      name: 'iXML USER',
      xml: libraryXml('Aurora Bank', 'Disc 001'),
      chunks: [],
      library: 'Aurora Bank',
      source: 'Disc 001'
    },
    {
      name: 'iXML ASWG',
      xml: '<BWFXML><ASWG><library>Aurora Bank</library><sourceId>unrelated ID</sourceId></ASWG></BWFXML>',
      chunks: [],
      library: 'Aurora Bank',
      source: undefined
    },
    {
      name: 'UTF-16 iXML',
      xml: Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(libraryXml('Forêt Bank', 'Disc 002'), 'utf16le')
      ]),
      chunks: [],
      library: 'Forêt Bank',
      source: 'Disc 002'
    },
    {
      name: 'RIFF INFO',
      xml: '<BWFXML/>',
      chunks: [info('Aurora Bank', 'Disc 003')],
      library: 'Aurora Bank',
      source: 'Disc 003'
    },
    {
      name: 'Latin-1 INFO',
      xml: '<BWFXML/>',
      chunks: [info('Forêt Bank', 'Disque été', 'latin1')],
      library: 'Forêt Bank',
      source: 'Disque été'
    },
    {
      name: 'legacy Soundminer',
      xml: '<BWFXML/>',
      chunks: [sndm('Soundminer Bank'), info('Product title', 'Disc 004')],
      library: 'Soundminer Bank',
      source: 'Disc 004'
    },
    {
      name: 'explicit iXML precedence',
      xml: libraryXml('Explicit Bank', 'Explicit Disc'),
      chunks: [info('Product title', 'Legacy Disc'), sndm('Legacy Bank')],
      library: 'Explicit Bank',
      source: 'Explicit Disc'
    },
    {
      name: 'empty iXML fallback',
      xml: libraryXml('  ', ''),
      chunks: [info('INFO Bank', 'INFO Disc')],
      library: 'INFO Bank',
      source: 'INFO Disc'
    },
    {
      name: 'unrelated production fields',
      xml: '<BWFXML><PROJECT>Film</PROJECT><TAPE>Roll</TAPE><USER><SOURCEID>ID</SOURCEID></USER></BWFXML>',
      chunks: [],
      library: undefined,
      source: undefined
    },
    {
      name: 'malformed INFO bounds',
      xml: '<BWFXML/>',
      chunks: [
        chunk('LIST', Buffer.concat([Buffer.from('INFOIPRD'), Buffer.from([255, 255, 255, 255])]))
      ],
      library: undefined,
      source: undefined
    },
    {
      name: 'malformed Soundminer bounds',
      xml: '<BWFXML/>',
      chunks: [chunk('SNDM', Buffer.alloc(12)), info('Safe Bank', 'Safe Disc')],
      library: 'Safe Bank',
      source: 'Safe Disc'
    },
    {
      name: 'oversized INFO ignored',
      xml: '<BWFXML/>',
      chunks: [chunk('LIST', Buffer.concat([Buffer.from('INFO'), Buffer.alloc(256 * 1024)]))],
      library: undefined,
      source: undefined
    }
  ])('indexes Library and Source from $name', async (fixture) => {
    const file = join(root, 'sound.bwf')
    const bytes = wave(fixture.xml, undefined, fixture.chunks)
    await writeFile(file, bytes)
    const catalog = await activateCatalog(storage, root)
    try {
      expect(await reindexFolder(catalog.db, root)).toMatchObject({
        complete: true,
        fileCount: 1,
        errors: 0
      })
      const [row] = searchSounds(catalog.db, { query: '' })
      expect(row.metadata?.library).toBe(fixture.library)
      expect(row.metadata?.source).toBe(fixture.source)
      expect(row).toMatchObject({ duration: 1, channels: 2, sample_rate: 48000 })
      expect((await readFile(file)).equals(bytes)).toBe(true)
    } finally {
      catalog.db.close()
    }
  })

  it.each([
    {
      name: 'iXML USER fields',
      xml: '<BWFXML><USER><CATEGORY>User Category</CATEGORY><SUBCATEGORY>User Leaf</SUBCATEGORY></USER></BWFXML>',
      chunks: [],
      category: 'User Category',
      subcategory: 'User Leaf'
    },
    {
      name: 'iXML ASWG fields',
      xml: '<BWFXML><ASWG><category>ASWG Category</category><subCategory>ASWG Leaf</subCategory></ASWG></BWFXML>',
      chunks: [],
      category: 'ASWG Category',
      subcategory: 'ASWG Leaf'
    },
    {
      name: 'RIFF INFO genre',
      xml: '<BWFXML/>',
      chunks: [
        chunk(
          'LIST',
          Buffer.concat([
            Buffer.from('INFO'),
            chunk('IGNR', Buffer.from('Catégorie cinéma\0', 'latin1'))
          ])
        )
      ],
      category: 'Catégorie cinéma',
      subcategory: null
    },
    {
      name: 'legacy Soundminer category',
      xml: '<BWFXML/>',
      chunks: [sndm('Test Bank', 'Soundminer Category')],
      category: 'Soundminer Category',
      subcategory: null
    },
    {
      name: 'embedded USER CatID',
      xml: '<BWFXML><USER><CATID>WOODHndl</CATID></USER></BWFXML>',
      chunks: [],
      category: 'WOOD',
      subcategory: 'HANDLE'
    },
    {
      name: 'embedded ASWG CatID',
      xml: '<BWFXML><ASWG><catId>AIRBlow</catId></ASWG></BWFXML>',
      chunks: [],
      category: 'AIR',
      subcategory: 'BLOW'
    },
    {
      name: 'explicit category precedence without mixing subcategories',
      xml: '<BWFXML><USER><CATEGORY>User Category</CATEGORY></USER><ASWG><category>Other Category</category><subCategory>Other Leaf</subCategory><catId>WOODHndl</catId></ASWG></BWFXML>',
      chunks: [
        sndm('Test Bank', 'Legacy Category'),
        chunk(
          'LIST',
          Buffer.concat([Buffer.from('INFO'), chunk('IGNR', Buffer.from('Legacy Genre\0'))])
        )
      ],
      category: 'User Category',
      subcategory: null
    },
    {
      name: 'missing category metadata',
      xml: '<BWFXML><PROJECT>Unrelated project</PROJECT></BWFXML>',
      chunks: [],
      category: 'Uncategorized',
      subcategory: null
    },
    {
      name: 'unknown embedded CatID',
      xml: '<BWFXML><CATID>UNKNOWN-ID</CATID></BWFXML>',
      chunks: [],
      category: 'Uncategorized',
      subcategory: null
    }
  ])('indexes Category from $name instead of guessing from the path', async (fixture) => {
    const file = join(root, 'WOODHndl_door_shotgun_explosion_kick.bwf')
    const bytes = wave(fixture.xml, undefined, fixture.chunks)
    await writeFile(file, bytes)
    const catalog = await activateCatalog(storage, root)
    try {
      expect(await reindexFolder(catalog.db, root)).toMatchObject({
        complete: true,
        fileCount: 1,
        errors: 0
      })
      const [row] = searchSounds(catalog.db, { query: '' })
      expect(row).toMatchObject({
        category: fixture.category,
        subcategory: fixture.subcategory,
        category_manual: false,
        matched_terms: []
      })
      expect(countMatchingSounds(catalog.db, { query: '', category: fixture.category })).toBe(1)
      expect(getCategoryFacets(catalog.db)).toEqual([
        expect.objectContaining({ category: fixture.category, count: 1 })
      ])
      if (fixture.category === 'Uncategorized') {
        expect(row.metadata?.category).toBeUndefined()
        expect(row.metadata?.ucs).toBeUndefined()
      } else {
        expect(row.metadata?.category).toBe(fixture.category)
      }
      expect((await readFile(file)).equals(bytes)).toBe(true)
    } finally {
      catalog.db.close()
    }
  })

  it('replaces legacy category guesses with embedded categories on an unchanged file', async () => {
    const file = join(root, 'door_explosion.bwf')
    const bytes = wave(
      '<BWFXML><USER><CATEGORY>Embedded Category</CATEGORY><SUBCATEGORY>Embedded Leaf</SUBCATEGORY></USER></BWFXML>'
    )
    await writeFile(file, bytes)
    const catalog = await activateCatalog(storage, root)
    let db = catalog.db
    try {
      await reindexFolder(db, root)
      const [before] = searchSounds(db, { query: '' })
      db.prepare(
        `UPDATE sounds SET category = 'Legacyguess', subcategory = 'Guessedleaf',
        confidence = 0.9, matched_terms = '["door"]', catalog_version = 5,
        metadata_json = json_remove(metadata_json, '$.category', '$.subcategory'), metadata_text = '' WHERE path = ?`
      ).run(file)
      db.close()
      db = openDatabase(root, catalog.filename)
      expect(searchSounds(db, { query: '' })[0].category).toBe('Uncategorized')
      expect(searchSounds(db, { query: 'Legacyguess' })).toHaveLength(0)
      await reindexFolder(db, root)
      expect(
        searchSounds(db, { query: 'Embedded', category: 'Embedded Category' })[0]
      ).toMatchObject({
        id: before.id,
        category: 'Embedded Category',
        subcategory: 'Embedded Leaf',
        category_manual: false
      })
      expect(getCategoryFacets(db)[0].category).toBe('Embedded Category')
      expect((await readFile(file)).equals(bytes)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('restores embedded categories when manual overrides are cleared', async () => {
    await writeFile(
      join(root, 'with-category.wav'),
      wave(
        '<BWFXML><USER><CATEGORY>File Category</CATEGORY><SUBCATEGORY>File Leaf</SUBCATEGORY></USER></BWFXML>'
      )
    )
    await writeFile(join(root, 'without-category.wav'), wave('<BWFXML/>'))
    const catalog = await activateCatalog(storage, root)
    try {
      await reindexFolder(catalog.db, root)
      const rows = searchSounds(catalog.db, { query: '', sortBy: 'filename' })
      for (const row of rows) setCategory(catalog.db, row.path, 'Local Override', 'Local Leaf')
      clearCategory(catalog.db, rows[0].path)
      clearCategories(catalog.db, [rows[1].path])
      expect(searchSounds(catalog.db, { query: '', sortBy: 'filename' })).toMatchObject([
        { category: 'File Category', subcategory: 'File Leaf', category_manual: false },
        { category: 'Uncategorized', subcategory: null, category_manual: false }
      ])
      expect(searchSounds(catalog.db, { query: 'Override' })).toHaveLength(0)
      await reindexFolder(catalog.db, root)
      expect(searchSounds(catalog.db, { query: '', category: 'File Category' })).toHaveLength(1)
    } finally {
      catalog.db.close()
    }
  })

  it('searches and sorts Library and Source with stable pages, including offline catalogs', async () => {
    const fixtures = [
      { filename: 'zulu.wav', library: 'Alpha bankonly', source: 'Beta sourceonly' },
      { filename: 'alpha.wav', library: 'Zebra bankonly', source: 'Alpha sourceonly' },
      { filename: 'beta.wav', library: 'alpha bankonly', source: 'Zebra sourceonly' },
      { filename: 'blank.wav', library: '', source: '' },
      { filename: 'plain.wav', library: '', source: '' }
    ]
    for (const fixture of fixtures) {
      await writeFile(
        join(root, fixture.filename),
        wave(libraryXml(fixture.library, fixture.source))
      )
    }
    const catalog = await activateCatalog(storage, root)
    try {
      expect(await reindexFolder(catalog.db, root)).toMatchObject({ complete: true, fileCount: 5 })
      expect(countMatchingSounds(catalog.db, { query: 'bankonly sourceonly' })).toBe(3)
      const orders = {
        library: {
          asc: ['beta.wav', 'zulu.wav', 'alpha.wav'],
          desc: ['alpha.wav', 'beta.wav', 'zulu.wav']
        },
        source: {
          asc: ['alpha.wav', 'zulu.wav', 'beta.wav'],
          desc: ['beta.wav', 'zulu.wav', 'alpha.wav']
        }
      }
      for (const sortBy of ['library', 'source'] as const) {
        for (const sortDir of ['asc', 'desc'] as const) {
          const params = { query: '', sortBy, sortDir }
          const rows = searchSounds(catalog.db, params)
          expect(rows.map((row) => row.filename)).toEqual([
            ...orders[sortBy][sortDir],
            'blank.wav',
            'plain.wav'
          ])
          const pages = [0, 2, 4].flatMap((offset) =>
            searchSounds(catalog.db, { ...params, limit: 2, offset })
          )
          expect(pages.map((row) => row.id)).toEqual(rows.map((row) => row.id))
        }
      }
      await rename(root, join(temp, 'disconnected-media'))
      expect(await catalogView(catalog)).toMatchObject({ online: false })
      expect(
        searchSounds(catalog.db, { query: 'sourceonly', sortBy: 'library' }).map(
          (row) => row.filename
        )
      ).toEqual(orders.library.asc)
    } finally {
      catalog.db.close()
    }
  })

  it('refreshes Library and Source in an unchanged legacy catalog without losing identity', async () => {
    const file = join(root, 'legacy.bwf')
    const bytes = wave(libraryXml('AuroraBank', 'QuarryDisc'))
    await writeFile(file, bytes)
    const catalog = await activateCatalog(storage, root)
    try {
      await reindexFolder(catalog.db, root)
      const [before] = searchSounds(catalog.db, { query: '' })
      // Simulate metadata stored before Library and Source were read by the indexer.
      catalog.db
        .prepare(
          `UPDATE sounds SET metadata_json = json_remove(metadata_json, '$.library', '$.source'),
        metadata_text = '', catalog_version = 3 WHERE path = ?`
        )
        .run(file)
      expect(searchSounds(catalog.db, { query: 'AuroraBank QuarryDisc' })).toHaveLength(0)
      expect(await reindexFolder(catalog.db, root)).toMatchObject({ complete: true, fileCount: 1 })
      expect(searchSounds(catalog.db, { query: 'AuroraBank QuarryDisc' })[0]).toMatchObject({
        id: before.id,
        metadata: { library: 'AuroraBank', source: 'QuarryDisc' }
      })
      expect((await readFile(file)).equals(bytes)).toBe(true)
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
      const scan = () =>
        reindexFolder(db, catalog.source.folder, undefined, catalog.source.identity)
      await scan()
      setCategory(db, file, 'Manual Category', 'Manual Leaf')
      const [before] = searchSounds(db, { query: '' })
      const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      // Inject one unreadable directory consistently on macOS and Windows.
      vi.mocked(opendir).mockImplementation(async (path) => {
        if (String(path) === subtree)
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
        return actualFs.opendir(path)
      })
      try {
        expect(await scan()).toMatchObject({ complete: false, errors: 1 })
        expect(searchSounds(db, { query: '' })[0]).toMatchObject({
          id: before.id,
          category: 'Manual Category',
          category_manual: true,
          missing: false
        })
      } finally {
        vi.mocked(opendir).mockImplementation(actualFs.opendir)
      }
      await unlink(file)
      expect(await scan()).toMatchObject({ complete: true, fileCount: 0 })
      expect(searchSounds(db, { query: '', availableOnly: true })).toEqual([])
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({
        id: before.id,
        category: 'Manual Category',
        category_manual: true,
        missing: true
      })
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
        id: before.id,
        category: 'Manual Category',
        category_manual: true,
        missing: false,
        path: join(moved, 'subtree', 'sound.wav')
      })
      expect(listCatalogs(storage)[0].folder).toBe(moved)
    } finally {
      db.close()
    }
  })

  it('keeps separate catalogs and ignores XML declarations for entities', async () => {
    const another = join(temp, 'another')
    await mkdir(another)
    await writeFile(
      join(root, 'NOTaCatID_test.wav'),
      wave('<!DOCTYPE BWFXML [<!ENTITY e "bad">]><BWFXML><PROJECT>&e;</PROJECT></BWFXML>')
    )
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
