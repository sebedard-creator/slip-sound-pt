import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { countMatchingSounds, dbPathForFolder, getSoundByPath, insertSounds, MAX_SEARCH_PAGE, openDatabase,
  searchSelectionPage, searchSounds, searchTablePage } from './db'

let root: string
let db: DatabaseSync
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'slip-scale-test-')); db = openDatabase(root) })
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }) })

function add(n: number, description?: string, library?: string, source?: string) {
  insertSounds(db, [{ path: join(root, `sound-${n}.wav`), filename: `sound-${n}.wav`, duration: n,
    channels: n % 2 + 1, sample_rate: 48000, filesize: n, category: 'Nature', subcategory: null,
    confidence: 1, matched_terms: [], folder: '', metadata: { library, source,
      ...(description ? { bwf: { description, originator: '', originatorReference: '', originationDate: '',
        originationTime: '', timeReference: '0', version: 0, codingHistory: 'long history'.repeat(1000) } } : {}) } }])
}

it('keeps indexed metadata projections in sync with rescans and direct JSON updates', () => {
  add(1, 'Wind', 'Forest', 'Recorder A')
  expect(db.prepare('SELECT sort_description, sort_library, sort_source FROM sounds').get())
    .toMatchObject({ sort_description: 'Wind', sort_library: 'Forest', sort_source: 'Recorder A' })
  add(1, 'Birds', 'Nature', 'Recorder B')
  expect(db.prepare('SELECT sort_description, sort_library, sort_source FROM sounds').get())
    .toMatchObject({ sort_description: 'Birds', sort_library: 'Nature', sort_source: 'Recorder B' })
  db.prepare('UPDATE sounds SET metadata_json = ?').run(JSON.stringify({ library: 'Changed' }))
  expect(db.prepare('SELECT sort_description, sort_library, sort_source FROM sounds').get())
    .toMatchObject({ sort_description: null, sort_library: 'Changed', sort_source: null })
})

it.each(['description', 'library', 'source'] as const)('uses indexed %s ordering in both directions with missing values last', column => {
  add(1, 'Zulu', 'Zulu', 'Zulu'); add(2); add(3, 'alpha', 'alpha', 'alpha')
  expect(searchSounds(db, { query: '', sortBy: column, sortDir: 'asc' }).map(row => row.duration)).toEqual([3, 1, 2])
  expect(searchSounds(db, { query: '', sortBy: column, sortDir: 'desc' }).map(row => row.duration)).toEqual([1, 3, 2])
  for (const direction of ['ASC', 'DESC']) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM sounds s
      ORDER BY s.sort_${column} COLLATE NOCASE ${direction} NULLS LAST, s.filename COLLATE NOCASE, s.id LIMIT 100`).all()
    expect(JSON.stringify(plan)).not.toContain('TEMP B-TREE')
    expect(JSON.stringify(plan)).toContain(`idx_sort_${column}_${direction.toLowerCase()}`)
  }
})

it('returns light table pages and cursor-based selection pages without bulk metadata', () => {
  for (let n = 1; n <= 8; n++) add(n, 'wind', 'Library', 'Source')
  const full = searchSounds(db, { query: 'wind' })
  const page = searchTablePage(db, { query: 'wind' })
  expect(full[0].metadata?.bwf?.codingHistory?.length).toBeGreaterThan(1000)
  expect(page[0].metadata?.bwf?.description).toBe('wind')
  expect(page[0].metadata?.bwf?.codingHistory).toBeUndefined()
  const selected = searchSelectionPage(db, { query: 'wind', channels: 1 }, 2)
  expect(selected.map(row => row.id)).toEqual([4, 6, 8])
  expect(selected.every(row => row.metadata === undefined)).toBe(true)
  expect(searchSounds(db, { query: '', limit: Number.MAX_SAFE_INTEGER }).length).toBeLessThanOrEqual(MAX_SEARCH_PAGE)
  expect(() => searchSelectionPage(db, { query: '' }, -1)).toThrow('cursor')
})

it('migrates existing metadata without changing local edits or popularity', () => {
  const file = join(root, 'legacy.sqlite')
  const legacy = new DatabaseSync(file)
  legacy.exec(`CREATE TABLE sounds(id INTEGER PRIMARY KEY, path TEXT UNIQUE, filename TEXT, duration REAL, channels INTEGER,
    sample_rate INTEGER, filesize INTEGER, category TEXT, category_manual INTEGER, popularity INTEGER, metadata_json TEXT);
    INSERT INTO sounds VALUES (1, '/old/a.wav', 'a.wav', 2, 2, 48000, 100, 'Manual', 1, 37,
      '{"bwf":{"description":"Old description"},"library":"Old library","source":"Old source"}');`)
  legacy.close()
  const migrated = openDatabase('/old', file)
  try {
    expect(getSoundByPath(migrated, '/old/a.wav')).toMatchObject({ category: 'Manual', category_manual: true, popularity: 37 })
    expect(migrated.prepare('SELECT sort_description, sort_library, sort_source FROM sounds').get())
      .toMatchObject({ sort_description: 'Old description', sort_library: 'Old library', sort_source: 'Old source' })
    expect(migrated.prepare("SELECT sql FROM sqlite_master WHERE name = 'sounds_fts'").get()?.sql).toContain("prefix = '2 3'")
    expect(migrated.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
  } finally { migrated.close() }
})

it('invalidates FTS strategy estimates after updates from the same connection', () => {
  add(1, 'wind')
  expect(countMatchingSounds(db, { query: 'wind' })).toBe(1)
  add(2, 'wind')
  expect(countMatchingSounds(db, { query: 'wind' })).toBe(2)
  expect(searchSounds(db, { query: 'wind', category: 'Nature' })).toHaveLength(2)
})

it('finds terms present only in Description, Category, Library or Source through the indexed search', () => {
  add(1, 'Cascadingwater', 'Northernforest', 'Fieldrecorder')
  for (const query of ['Cascading', 'Nature', 'Northern', 'Fieldrec']) {
    expect(searchSounds(db, { query }).map(row => row.id), query).toEqual([1])
    expect(countMatchingSounds(db, { query }), query).toBe(1)
  }
})

it('caches broad FTS document IDs, pages by cursor and refreshes after source changes', () => {
  db.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<50010)
    INSERT INTO sounds(path,filename,metadata_text) SELECT '/large/'||n||'.wav',printf('%06d.wav',n),'wind forest' FROM seq;`)
  const first = searchSelectionPage(db, { query: 'wind' })
  expect(first).toHaveLength(1000)
  expect(first[0].id).toBe(1)
  expect(searchSelectionPage(db, { query: 'wind' }, first.at(-1)!.id)[0].id).toBe(1001)
  db.prepare("UPDATE sounds SET metadata_text = 'rain' WHERE id = 1").run()
  expect(searchSounds(db, { query: 'wind', sortBy: 'filename', limit: 1 })[0].id).toBe(2)
  const reader = new DatabaseSync(dbPathForFolder(root), { readOnly: true })
  try {
    reader.exec('PRAGMA temp_store = MEMORY; BEGIN')
    expect(searchTablePage(reader, { query: 'wind', sortBy: 'filename', limit: 1 })[0].id).toBe(2)
    reader.exec('COMMIT')
    db.prepare("UPDATE sounds SET metadata_text = 'rain' WHERE id = 2").run()
    expect(searchTablePage(reader, { query: 'wind', sortBy: 'filename', limit: 1 })[0].id).toBe(3)
  } finally { reader.close() }
}, 30000)
