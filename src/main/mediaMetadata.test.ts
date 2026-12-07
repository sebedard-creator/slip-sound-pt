import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CATALOG_METADATA_VERSION, readCatalogMedia } from './mediaMetadata'
import { countMatchingSounds, openDatabase, searchSounds, searchTablePage } from './db'
import { reindexFolder } from './indexer'
import { Blowfish } from 'egoroof-blowfish'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'slip-id3-metadata-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function chunk(id: string, bytes: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.write(id)
  header.writeUInt32LE(bytes.length, 4)
  return Buffer.concat([header, bytes, Buffer.alloc(bytes.length % 2)])
}

function smed(xml: string, encoding: 'utf8' | 'utf16le' = 'utf16le'): Buffer {
  const plain =
    encoding === 'utf16le'
      ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, encoding)])
      : Buffer.from(xml)
  const encrypted = Buffer.from(
    new Blowfish('u7w58he4746', Blowfish.MODE.ECB, Blowfish.PADDING.NULL).encode(plain)
  ).subarray(0, Math.ceil(plain.length / 8) * 8)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(plain.length)
  return chunk('SMED', Buffer.concat([length, encrypted]))
}

it.each(['utf8', 'utf16le'] as const)(
  'reads authoritative Soundminer SMED %s metadata instead of inferring it from production fields',
  async (encoding) => {
    const bytes = wave(tag(sampleFrames()), {
      xml: '<BWFXML><TAKE>Unrelated take</TAKE><TAPE>Unrelated tape</TAPE><USER><LIBRARY>Old public value</LIBRARY></USER></BWFXML>',
      smed: false,
      extra: [
        smed(
          '<MAGIC><Library>TSP fx Seb</Library><Category>Sfx Seb 2006</Category><Source>AZ_TSP 501</Source></MAGIC>',
          encoding
        )
      ]
    })
    const result = await read(bytes)
    expect(result.metadata).toMatchObject({
      library: 'TSP fx Seb',
      category: 'Sfx Seb 2006',
      source: 'AZ_TSP 501'
    })
    expect(await readFile(join(root, 'sample.wav'))).toEqual(bytes)
  }
)

it('reads explicit Steinberg library/category fields in iXML', async () => {
  const xml =
    '<BWFXML><STEINBERG><ATTR_LIST><ATTR><NAME>MediaLibrary</NAME><VALUE>Blastwave Imaging Elements</VALUE></ATTR><ATTR><NAME>MediaCategoryPost</NAME><VALUE>5.1 SFX Crystal</VALUE></ATTR></ATTR_LIST></STEINBERG></BWFXML>'
  expect((await read(wave(tag(sampleFrames()), { xml }))).metadata).toMatchObject({
    library: 'Blastwave Imaging Elements',
    category: '5.1 SFX Crystal'
  })
})

it('supports observed Soundminer album-artist/owner library aliases without overriding its legacy primary tag', async () => {
  const aliases = Buffer.concat([
    frame('TPE2', encoded('Blastwave Imaging Elements')),
    frame('TOWN', encoded('Owner fallback'))
  ])
  expect((await read(wave(tag(aliases)))).metadata.library).toBe('Blastwave Imaging Elements')
  expect(
    (await read(wave(tag(Buffer.concat([aliases, frame('TPE1', encoded('Primary library'))])))))
      .metadata.library
  ).toBe('Primary library')
})

it('rejects invalid SMED bounds, non-MAGIC XML and XML entities while retaining safe fallback fields', async () => {
  for (const bad of [
    chunk('SMED', Buffer.alloc(12, 255)),
    smed('<OTHER><Library>Wrong</Library></OTHER>'),
    smed('<!DOCTYPE MAGIC [<!ENTITY unsafe "bad">]><MAGIC><Library>&unsafe;</Library></MAGIC>')
  ]) {
    const result = await read(wave(tag(sampleFrames()), { smed: false, extra: [bad] }))
    expect(result.metadata.library).toBe('SoundStorm Library')
  }
})

function safeSize(size: number): Buffer {
  return Buffer.from([(size >>> 21) & 0x7f, (size >>> 14) & 0x7f, (size >>> 7) & 0x7f, size & 0x7f])
}

function frame(id: string, bytes: Buffer, version = 3, flags = 0): Buffer {
  const header = Buffer.alloc(10)
  header.write(id)
  if (version === 4) safeSize(bytes.length).copy(header, 4)
  else header.writeUInt32BE(bytes.length, 4)
  header[9] = flags
  return Buffer.concat([header, bytes])
}

function tag(body: Buffer, version = 3, flags = 0): Buffer {
  const header = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, version, 0, flags]),
    safeSize(body.length)
  ])
  const footer =
    version === 4 && flags & 0x10
      ? Buffer.concat([Buffer.from('3DI'), header.subarray(3)])
      : Buffer.alloc(0)
  return Buffer.concat([header, body, footer])
}

function encoded(
  value: string,
  encoding: 'latin1' | 'utf8' | 'utf16le' | 'utf16be' | 'utf16be-bom' = 'latin1'
): Buffer {
  if (encoding === 'latin1') return Buffer.concat([Buffer.from([0]), Buffer.from(value, 'latin1')])
  if (encoding === 'utf8') return Buffer.concat([Buffer.from([3]), Buffer.from(value, 'utf8')])
  const body = Buffer.from(value + '\0', 'utf16le')
  if (encoding === 'utf16le') return Buffer.concat([Buffer.from([1, 0xff, 0xfe]), body])
  return Buffer.concat([
    encoding === 'utf16be-bom' ? Buffer.from([1, 0xfe, 0xff]) : Buffer.from([2]),
    body.swap16()
  ])
}

function sampleFrames(version = 3): Buffer {
  // Synthetic metadata follows the supplied WAV's layout, without its audio or encrypted metadata.
  return Buffer.concat([
    frame('COMM', Buffer.from([0, 0, 0, 0, 0]), version),
    frame('TIT3', encoded('A description'), version),
    frame('TPE1', encoded('SoundStorm Library'), version),
    frame('TCON', encoded('Siren, Emergency'), version),
    frame('TOAL', encoded('S_025956'), version),
    frame('GEOB', Buffer.alloc(200), version),
    Buffer.alloc(20)
  ])
}

function wave(
  id3: Buffer,
  options: { originator?: string; description?: string; bext?: boolean; smed?: boolean; xml?: string; id?: string; extra?: Buffer[] } = {}
): Buffer {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1)
  fmt.writeUInt16LE(2, 2)
  fmt.writeUInt32LE(48000, 4)
  fmt.writeUInt32LE(288000, 8)
  fmt.writeUInt16LE(6, 12)
  fmt.writeUInt16LE(24, 14)
  const bext = Buffer.alloc(602)
  bext.write(options.description ?? 'Sirens from a stationary vehicle')
  bext.write(options.originator ?? 'Soundminer', 256)
  bext.write('Unrelated origin reference', 288)
  const body = Buffer.concat([
    Buffer.from('WAVE'),
    chunk('fmt ', fmt),
    ...(options.bext === false ? [] : [chunk('bext', bext)]),
    chunk('data', Buffer.alloc(288)),
    chunk('iXML', Buffer.from(options.xml ?? '<BWFXML/>')),
    chunk(options.id ?? 'ID3 ', id3),
    ...(options.smed === false ? [] : [chunk('SMED', Buffer.alloc(32))]),
    ...(options.extra ?? [])
  ])
  const header = Buffer.alloc(8)
  header.write('RIFF')
  header.writeUInt32LE(body.length, 4)
  return Buffer.concat([header, body])
}

async function read(bytes: Buffer, name = 'sample.wav') {
  const path = join(root, name)
  await writeFile(path, bytes)
  return readCatalogMedia(path, bytes.length)
}

it.each([
  ['utf8', true], ['utf16le', true], ['utf8', false], ['utf16le', false]
] as const)('reads a Soundminer %s Description with BWF present=%s without fabricating BWF fields', async (encoding, bext) => {
  const description = "Ville, nuit calme, flaques d'eau & ventilation légère"
  const bytes = wave(tag(sampleFrames()), {
    bext, description: '', smed: false,
    extra: [smed(`<MAGIC><Description>${description.replace('&', '&amp;')}</Description></MAGIC>`, encoding)]
  })
  const result = await read(bytes)
  expect(result.metadata.description).toBe(description)
  expect(result.metadata.bwf?.description).toBe(bext ? '' : undefined)
  if (!bext) expect(result.metadata.bwf).toBeUndefined()
  expect(result.audio).toEqual({ channels: 2, sampleRate: 48000, duration: 0.001 })
  expect(await readFile(join(root, 'sample.wav'))).toEqual(bytes)
})

it('prefers SMED Description while retaining the physical BWF description and origin reference', async () => {
  const result = await read(wave(tag(sampleFrames()), {
    smed: false,
    extra: [smed('<MAGIC><Description>Current description</Description><BWDescription>Older alias</BWDescription></MAGIC>')]
  }))
  expect(result.metadata).toMatchObject({
    description: 'Current description',
    bwf: { description: 'Sirens from a stationary vehicle', originatorReference: 'Unrelated origin reference' }
  })
})

it('supports the Soundminer BWDescription alias when Description is absent', async () => {
  expect((await read(wave(tag(sampleFrames()), {
    smed: false, extra: [smed('<MAGIC><BWDescription>Legacy description</BWDescription></MAGIC>')]
  }))).metadata.description).toBe('Legacy description')
})

it.each([
  '<Description/>',
  '<SLIPSOUND_EMPTY_FIELDS>description</SLIPSOUND_EMPTY_FIELDS><Description>Stale description</Description>'
])('preserves an explicitly empty SMED description without resurrecting other descriptions: %s', async (fields) => {
  const result = await read(wave(tag(sampleFrames()), {
    smed: false,
    xml: '<BWFXML><BWF><BWF_DESCRIPTION>Old iXML</BWF_DESCRIPTION></BWF></BWFXML>',
    extra: [smed(`<MAGIC>${fields}<BWDescription>Old alias</BWDescription></MAGIC>`)]
  }))
  expect(result.metadata.description).toBe('')
  expect(result.metadata.bwf?.description).toBe('Sirens from a stationary vehicle')
})

it.each([
  '<BWF><BWF_DESCRIPTION>Explicit description</BWF_DESCRIPTION></BWF>',
  '<BEXT><BWF_DESCRIPTION>Explicit description</BWF_DESCRIPTION></BEXT>',
  '<USER><DESCRIPTION>Explicit description</DESCRIPTION></USER>'
])('uses explicit iXML Description when BWF and SMED descriptions are absent: %s', async (fields) => {
  const xml = `<BWFXML>${fields}<NOTE>Unrelated note</NOTE><TAKE>Unrelated take</TAKE></BWFXML>`
  expect((await read(wave(tag(sampleFrames()), { description: '', xml }))).metadata.description)
    .toBe('Explicit description')
  expect((await read(wave(tag(sampleFrames()), { xml }))).metadata.description)
    .toBe('Sirens from a stationary vehicle')
})

it('uses ID3 TIT3 as a last Description fallback only for Soundminer-authored media', async () => {
  const id3 = tag(frame('TIT3', encoded('Échos lointains', 'utf8')))
  expect((await read(wave(id3, { description: '', smed: false }))).metadata.description)
    .toBe('Échos lointains')
  const unrelated = await read(wave(id3, {
    description: '', smed: false, originator: 'Other recorder',
    xml: '<BWFXML><NOTE>Do not infer a description</NOTE><TAKE>Nor from a take</TAKE></BWFXML>'
  }))
  expect(unrelated.metadata.description).toBeUndefined()
})

it.each([3, 4])(
  'reads the three Soundminer ID3v2.%i fields after audio and ignores private blobs',
  async (version) => {
    const bytes = wave(tag(sampleFrames(version), version))
    const result = await read(bytes)
    expect(result.metadata).toMatchObject({
      library: 'SoundStorm Library',
      source: 'S_025956',
      category: 'Siren, Emergency',
      bwf: {
        description: 'Sirens from a stationary vehicle',
        originatorReference: 'Unrelated origin reference'
      }
    })
    expect(result.metadata.subcategory).toBeUndefined()
    expect(result.audio).toEqual({ channels: 2, sampleRate: 48000, duration: 0.001 })
    expect(await readFile(join(root, 'sample.wav'))).toEqual(bytes)
  }
)

it.each(['latin1', 'utf8', 'utf16le', 'utf16be', 'utf16be-bom'] as const)(
  'decodes %s ID3 text without losing accented or Unicode characters',
  async (encoding) => {
    const value = encoding === 'latin1' ? 'Forêt Bank' : 'Forêt 音 Bank'
    const result = await read(wave(tag(frame('TPE1', encoded(value, encoding), 4), 4)))
    expect(result.metadata.library).toBe(value)
  }
)

it('recognizes either a Soundminer originator or a later SMED marker, without guessing from music tags', async () => {
  const id3 = tag(sampleFrames())
  expect(
    (await read(wave(id3, { smed: false, originator: 'Soundminer v4' }))).metadata.library
  ).toBe('SoundStorm Library')
  expect((await read(wave(id3, { originator: 'Other recorder' }))).metadata.source).toBe('S_025956')
  const unrelated = await read(
    wave(id3, { smed: false, originator: 'Other recorder' }),
    'SoundStorm-Siren-025956.wav'
  )
  expect(unrelated.metadata.library).toBeUndefined()
  expect(unrelated.metadata.source).toBeUndefined()
  expect(unrelated.metadata.category).toBeUndefined()
})

it('keeps explicit iXML fields above legacy ID3 and ID3 above generic RIFF INFO fallback', async () => {
  const info = chunk(
    'LIST',
    Buffer.concat([
      Buffer.from('INFO'),
      chunk('IPRD', Buffer.from('Product\0')),
      chunk('ISRC', Buffer.from('Other disc\0')),
      chunk('IGNR', Buffer.from('Other genre\0'))
    ])
  )
  const id3 = tag(sampleFrames())
  const explicit = await read(
    wave(id3, {
      extra: [info],
      xml: '<BWFXML><USER><LIBRARY>Explicit bank</LIBRARY><SOURCE>Explicit disc</SOURCE><CATEGORY>Explicit category</CATEGORY></USER></BWFXML>'
    })
  )
  expect(explicit.metadata).toMatchObject({
    library: 'Explicit bank',
    source: 'Explicit disc',
    category: 'Explicit category'
  })
  const fallback = await read(wave(id3, { extra: [info] }))
  expect(fallback.metadata).toMatchObject({
    library: 'SoundStorm Library',
    source: 'S_025956',
    category: 'Siren, Emergency'
  })
})

it.each([3, 4])('skips an ID3v2.%i extended header correctly', async (version) => {
  const extension =
    version === 3
      ? Buffer.concat([Buffer.from([0, 0, 0, 6]), Buffer.alloc(6)])
      : Buffer.concat([safeSize(6), Buffer.from([1, 0])])
  const parsed = await read(
    wave(
      tag(
        Buffer.concat([extension, sampleFrames(version)]),
        version,
        0x40 | (version === 4 ? 0x10 : 0)
      )
    )
  )
  expect(parsed.metadata.source).toBe('S_025956')
})

it('handles v2.3 tag unsynchronisation and v2.4 frame unsynchronisation/data-length indicators', async () => {
  const stuff = (bytes: Buffer): Buffer =>
    Buffer.from(Array.from(bytes).flatMap((value) => (value === 0xff ? [value, 0] : [value])))
  const text = encoded('ÿà Bank')
  const v3 = await read(wave(tag(stuff(frame('TPE1', text)), 3, 0x80)))
  expect(v3.metadata.library).toBe('ÿà Bank')
  const v4 = await read(
    wave(tag(frame('TPE1', stuff(Buffer.concat([safeSize(text.length), text])), 4, 0x03), 4))
  )
  expect(v4.metadata.library).toBe('ÿà Bank')
})

it.each([3, 4])(
  'ignores compressed/encrypted ID3v2.%i text while keeping subsequent readable frames',
  async (version) => {
    const parsed = await read(
      wave(
        tag(
          Buffer.concat([
            frame(
              'TPE1',
              encoded('Do not read compressed bytes'),
              version,
              version === 3 ? 0x80 : 0x08
            ),
            frame(
              'TOAL',
              encoded('Do not read encrypted bytes'),
              version,
              version === 3 ? 0x40 : 0x04
            ),
            frame('TCON', encoded('Siren, Emergency'), version)
          ]),
          version
        )
      )
    )
    expect(parsed.metadata.library).toBeUndefined()
    expect(parsed.metadata.source).toBeUndefined()
    expect(parsed.metadata.category).toBe('Siren, Emergency')
  }
)

it('rejects malformed tag/frame bounds, unsupported versions and oversized chunks without losing audio metadata', async () => {
  const invalidHeader = tag(sampleFrames())
  invalidHeader[6] = 0x80
  const invalidFrame = frame('TPE1', encoded('Bank'))
  invalidFrame.writeUInt32BE(99999, 4)
  const invalidV4 = frame('TPE1', encoded('Bank'), 4)
  invalidV4[4] = 0x80
  const malformed = [
    invalidHeader,
    tag(invalidFrame),
    tag(invalidV4, 4),
    tag(sampleFrames()).subarray(0, 40),
    tag(sampleFrames(), 2),
    tag(Buffer.from([0, 0, 0, 2]), 3, 0x40),
    Buffer.alloc(256 * 1024 + 1)
  ]
  for (const bytes of malformed) {
    const parsed = await read(wave(bytes))
    expect(parsed.metadata.library).toBeUndefined()
    expect(parsed.metadata.source).toBeUndefined()
    expect(parsed.metadata.category).toBeUndefined()
    expect(parsed.audio.channels).toBe(2)
  }
})

it('ignores invalid text encodings and accepts lowercase RIFF id3 chunks', async () => {
  const bytes = tag(
    Buffer.concat([
      frame('TPE1', Buffer.from([1, 0xff, 0xfe, 0x42])),
      frame('TCON', Buffer.from([3, 0xff])),
      frame('TOAL', encoded('S_025956'))
    ])
  )
  const parsed = await read(wave(bytes, { id: 'id3 ' }))
  expect(parsed.metadata.library).toBeUndefined()
  expect(parsed.metadata.category).toBeUndefined()
  expect(parsed.metadata.source).toBe('S_025956')
})

it('refreshes unchanged v6 files once, preserves legitimate cached categories/IDs/Popularity and indexes all three fields', async () => {
  const bytes = wave(tag(sampleFrames()))
  await writeFile(join(root, 'a.wav'), bytes)
  await writeFile(join(root, 'b.wav'), bytes)
  let db = openDatabase(root)
  try {
    await reindexFolder(db, root)
    const before = searchSounds(db, { query: '', sortBy: 'filename' })
    db.exec('UPDATE sounds SET catalog_version = 6, popularity = 37')
    db.prepare(
      "UPDATE sounds SET category = 'Uncategorized', confidence = 0, metadata_json = ?, metadata_text = '' WHERE filename = 'a.wav'"
    ).run(JSON.stringify({ bwf: { description: 'Sirens from a stationary vehicle' } }))
    db.close()
    db = openDatabase(root)
    expect(searchSounds(db, { query: '', sortBy: 'filename' })[1]).toMatchObject({
      category: 'Siren, Emergency',
      popularity: 37
    })
    expect(await reindexFolder(db, root)).toMatchObject({ complete: true, fileCount: 2, errors: 0 })
    const after = searchSounds(db, { query: '', sortBy: 'filename' })
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id))
    for (const row of after) {
      expect(row).toMatchObject({
        category: 'Siren, Emergency',
        popularity: 37,
        metadata: { library: 'SoundStorm Library', source: 'S_025956' }
      })
    }
    for (const query of ['SoundStorm', '025956', 'Emergency']) {
      expect(countMatchingSounds(db, { query })).toBe(2)
      expect(searchTablePage(db, { query })[0]).toMatchObject({
        category: 'Siren, Emergency',
        metadata: { library: 'SoundStorm Library', source: 'S_025956' }
      })
    }
    expect(db.prepare('SELECT DISTINCT catalog_version FROM sounds').all()).toEqual([
      { catalog_version: CATALOG_METADATA_VERSION }
    ])
    expect(await readFile(join(root, 'a.wav'))).toEqual(bytes)
  } finally {
    db.close()
  }
})

it('refreshes unchanged v8 descriptions into search, indexed ordering and light table pages, preserving IDs and Popularity', async () => {
  const files = ['Zulu rainfall', 'Alpha breeze'].map(description => wave(tag(sampleFrames()), {
    description: '', smed: false, extra: [smed(`<MAGIC><Description>${description}</Description></MAGIC>`)]
  }))
  await writeFile(join(root, 'a.wav'), files[0])
  await writeFile(join(root, 'b.wav'), files[1])
  let db = openDatabase(root)
  try {
    await reindexFolder(db, root)
    const before = db.prepare('SELECT id, file_key FROM sounds ORDER BY filename').all()
    db.prepare("UPDATE sounds SET catalog_version = 8, popularity = 37, metadata_json = ?, metadata_text = ''")
      .run(JSON.stringify({ bwf: { description: '' } }))
    db.close()
    db = openDatabase(root)
    expect(countMatchingSounds(db, { query: 'rainfall' })).toBe(0)
    expect(await reindexFolder(db, root)).toMatchObject({ complete: true, fileCount: 2, errors: 0 })
    expect(db.prepare('SELECT id, file_key FROM sounds ORDER BY filename').all()).toEqual(before)
    const rows = searchTablePage(db, { query: '', sortBy: 'description', sortDir: 'asc' })
    expect(rows.map(row => row.metadata?.description)).toEqual(['Alpha breeze', 'Zulu rainfall'])
    expect(rows.every(row => row.popularity === 37)).toBe(true)
    expect(searchTablePage(db, { query: 'rainfall' })[0].metadata?.description).toBe('Zulu rainfall')
    expect(countMatchingSounds(db, { query: 'breeze' })).toBe(1)
    expect(db.prepare('SELECT DISTINCT catalog_version FROM sounds').all())
      .toEqual([{ catalog_version: CATALOG_METADATA_VERSION }])
    expect(await readFile(join(root, 'a.wav'))).toEqual(files[0])
    expect(await readFile(join(root, 'b.wav'))).toEqual(files[1])
  } finally { db.close() }
})
