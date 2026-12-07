import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getSoundByPath, insertSounds, openDatabase, searchSounds } from './db'
import { beginSpotPopularity } from './popularity'
import type { ProToolsPlacement } from '../shared/proTools'

let root: string
let filename: string
let source: string
let db: DatabaseSync
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'slip-popularity-'))
  filename = join(root, 'catalog.sqlite')
  source = join(root, 'sound.wav')
  writeFileSync(source, Buffer.alloc(44))
  db = openDatabase(root, filename)
  insertSounds(db, [{ path: source, filename: 'sound.wav', duration: 1, channels: 8, sample_rate: 48000,
    filesize: 44, category: 'Ambience', subcategory: null, confidence: 1, matched_terms: [], folder: '',
    metadata: { library: 'Original Library' } }])
})
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }) })

it('counts a completed multi-channel Spot once and retains the counter after reopening', () => {
  const row = getSoundByPath(db, source)!
  expect(row.popularity).toBe(0)
  const metadata = row.metadata
  const bytes = readFileSync(source)
  const finish = beginSpotPopularity(filename, row.id)
  expect(finish({ message: 'Placed 8 channels', retryable: false })).toEqual({ path: source, popularity: 1 })
  expect(finish({ message: 'Placed 8 channels', retryable: false })).toBeUndefined()
  expect(getSoundByPath(db, source)!.metadata).toEqual(metadata)
  expect(readFileSync(source)).toEqual(bytes)
  db.close()
  db = openDatabase(root, filename)
  expect(getSoundByPath(db, source)!.popularity).toBe(1)
})

it.each([
  undefined,
  { error: 'Permission denied', retryable: true },
  { error: '1 of 3 channels confirmed', retryable: false },
  { message: 'Import prepared', retryable: true },
  { message: 'Partial', error: 'Failed second channel', retryable: false }
] as Array<ProToolsPlacement | undefined>)('does not count unconfirmed or partial placement: %j', result => {
  const row = getSoundByPath(db, source)!
  const finish = beginSpotPopularity(filename, row.id)
  expect(finish(result)).toBeUndefined()
  expect(getSoundByPath(db, source)!.popularity).toBe(0)
})

it('keeps the counter tied to the original catalog if its active writer closes during Spot', () => {
  const row = getSoundByPath(db, source)!
  const finish = beginSpotPopularity(filename, row.id)
  db.close()
  expect(finish({ message: 'Placed', retryable: false })?.popularity).toBe(1)
  db = openDatabase(root, filename)
  expect(getSoundByPath(db, source)!.popularity).toBe(1)
})

it('preserves Popularity on metadata refresh and sorts it numerically', () => {
  const row = getSoundByPath(db, source)!
  for (let i = 0; i < 12; i++) beginSpotPopularity(filename, row.id)({ message: 'Placed', retryable: false })
  insertSounds(db, [{ path: source, filename: 'renamed.wav', duration: 2, channels: 8, sample_rate: 48000,
    filesize: 44, category: 'Nature', subcategory: null, confidence: 1, matched_terms: [], folder: '' },
  { path: join(root, 'second.wav'), filename: 'second.wav', duration: 2, channels: 1, sample_rate: 48000,
    filesize: 44, category: 'Nature', subcategory: null, confidence: 1, matched_terms: [], folder: '' }])
  const second = getSoundByPath(db, join(root, 'second.wav'))!
  for (let i = 0; i < 2; i++) beginSpotPopularity(filename, second.id)({ message: 'Placed', retryable: false })
  expect(searchSounds(db, { query: '', sortBy: 'popularity', sortDir: 'desc' }).map(row => row.popularity)).toEqual([12, 2])
  expect(searchSounds(db, { query: '', sortBy: 'popularity', sortDir: 'asc' }).map(row => row.popularity)).toEqual([2, 12])
})

it('migrates old catalogs to a zero counter without changing existing records', () => {
  const legacy = join(root, 'legacy.sqlite')
  const old = new DatabaseSync(legacy)
  old.exec(`CREATE TABLE sounds (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL,
    filename TEXT NOT NULL, duration REAL, channels INTEGER, sample_rate INTEGER, filesize INTEGER);
    INSERT INTO sounds(path, filename, duration, channels) VALUES ('/old/sound.wav', 'sound.wav', 3, 2);`)
  old.close()
  const migrated = openDatabase('/old', legacy)
  try {
    expect(getSoundByPath(migrated, '/old/sound.wav')).toMatchObject({ duration: 3, channels: 2, popularity: 0 })
  } finally { migrated.close() }
})

it('ranks the most popular matching sound outside the loaded alphabetic page and breaks ties by filename', () => {
  insertSounds(db, Array.from({ length: 300 }, (_, index) => ({
    path: join(root, `match-${index}.wav`), filename: `match-${String(index).padStart(3, '0')}.wav`,
    duration: 1, channels: 2, sample_rate: 48000, filesize: 44, category: 'Ambience',
    subcategory: null, confidence: 1, matched_terms: [], folder: ''
  })))
  db.prepare('UPDATE sounds SET popularity=50 WHERE filename IN (?, ?)').run('match-299.wav', 'match-298.wav')
  // An unrelated sound with an even larger counter must not win this search.
  db.prepare('UPDATE sounds SET popularity=999 WHERE path=?').run(source)
  const loaded = searchSounds(db, { query: 'match', sortBy: 'filename', sortDir: 'asc', limit: 100 })
  expect(loaded.some(row => row.filename === 'match-298.wav')).toBe(false)
  const ranked = searchSounds(db, { query: 'match', channels: 2, sortBy: 'popularity', sortDir: 'desc', limit: 1 })
  expect(ranked).toHaveLength(1)
  expect(ranked[0]).toMatchObject({ filename: 'match-298.wav', popularity: 50 })
})
