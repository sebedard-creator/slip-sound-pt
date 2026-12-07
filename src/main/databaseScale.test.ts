import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { catalogCounts, countSounds, countMatchingSounds, dbPathForFolder, getSoundByPath, insertSounds, MAX_SEARCH_PAGE, openDatabase,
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

it('distinguishes physical files, grouped sounds and unavailable media after split grouping and removal', () => {
  expect(catalogCounts(db)).toEqual({ physicalFiles: 0, sounds: 0, availablePhysicalFiles: 0, availableSounds: 0 })
  for (let i = 1; i <= 10; i++) add(i)
  const path = (n: number): string => join(root, `sound-${n}.wav`)
  for (const primary of [3, 5]) db.prepare('INSERT INTO sound_groups(primary_path,original_filename,original_filesize,version) VALUES(?,?,?,?)')
    .run(path(primary), `sound-${primary}.wav`, primary, 'v1')
  for (const [member, primary] of [[4, 3], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5]])
    db.prepare('INSERT INTO sound_members VALUES(?,?)').run(path(member), path(primary))
  expect(catalogCounts(db)).toEqual({ physicalFiles: 10, sounds: 4, availablePhysicalFiles: 10, availableSounds: 4 })
  for (let n = 5; n <= 10; n++) db.prepare('UPDATE sounds SET missing=1 WHERE path=?').run(path(n))
  expect(catalogCounts(db)).toEqual({ physicalFiles: 10, sounds: 4, availablePhysicalFiles: 4, availableSounds: 3 })
  db.prepare('DELETE FROM sound_members WHERE primary_path=?').run(path(3))
  db.prepare('DELETE FROM sound_groups WHERE primary_path=?').run(path(3))
  for (const n of [3, 4]) db.prepare('DELETE FROM sounds WHERE path=?').run(path(n))
  expect(catalogCounts(db)).toEqual({ physicalFiles: 8, sounds: 3, availablePhysicalFiles: 2, availableSounds: 2 })
  expect(countSounds(db)).toBe(3)
  expect(countMatchingSounds(db, { query: '', availableOnly: true })).toBe(2)
})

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
  expect(page[0].metadata?.description).toBe('wind')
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

it('upgrades existing description projection triggers and preserves canonical empty values over stale BWF text', () => {
  add(1, 'Physical description', 'Library', 'Source')
  db.exec(`UPDATE sounds SET catalog_version = 8, popularity = 37;
    DROP TRIGGER sounds_sort_ai; DROP TRIGGER sounds_sort_au;`)
  const projection = `sort_description = NULLIF(json_extract(metadata_json, '$.bwf.description'), ''),
    sort_library = NULLIF(json_extract(metadata_json, '$.library'), ''),
    sort_source = NULLIF(json_extract(metadata_json, '$.source'), '')`
  db.exec(`CREATE TRIGGER sounds_sort_ai AFTER INSERT ON sounds BEGIN
      UPDATE sounds SET ${projection} WHERE id = new.id; END;
    CREATE TRIGGER sounds_sort_au AFTER UPDATE OF metadata_json ON sounds
    WHEN old.metadata_json IS NOT new.metadata_json BEGIN
      UPDATE sounds SET ${projection} WHERE id = new.id; END;`)
  db.close()
  db = openDatabase(root)
  expect(searchTablePage(db, { query: '' })[0]).toMatchObject({
    id: 1, popularity: 37, metadata: { description: 'Physical description' }
  })
  for (const name of ['sounds_sort_ai', 'sounds_sort_au']) {
    expect(db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name)?.sql)
      .toContain("'$.description'")
  }
  const update = db.prepare('UPDATE sounds SET metadata_json = ? WHERE id = 1')
  update.run(JSON.stringify({ description: 'Soundminer description', bwf: { description: 'Physical description' } }))
  expect(searchTablePage(db, { query: '' })[0].metadata?.description).toBe('Soundminer description')
  update.run(JSON.stringify({ description: '', bwf: { description: 'Stale description' } }))
  expect(db.prepare('SELECT sort_description FROM sounds WHERE id = 1').get()?.sort_description).toBeNull()
  expect(searchTablePage(db, { query: '' })[0].metadata?.description).toBe('')
  add(2, 'Legacy BWF fallback')
  update.run('{malformed JSON')
  expect(db.prepare('SELECT sort_description FROM sounds WHERE id = 1').get()?.sort_description).toBeNull()
  expect(searchTablePage(db, { query: '', sortBy: 'description' })[0].metadata?.description)
    .toBe('Legacy BWF fallback')
  expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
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
