import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  countMatchingSounds, dbPathForFolder, openDatabase, searchSelectionPage,
  searchSounds, searchTablePage, orderedSoundSelection, type SearchParams
} from './db'

let root: string
let db: DatabaseSync
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'slip-shuffle-'))
  db = openDatabase(root)
  db.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<1207)
    INSERT INTO sounds(path,filename,channels,popularity,metadata_text)
    SELECT '/library/'||n||'.wav',printf('%06d.wav',n),n%4+1,n,'wind forest' FROM seq;`)
})
afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})
const ids = (params: SearchParams): number[] => searchTablePage(db, params).map(row => row.id)

it('shuffles the complete matching set before paging, independently of column sorting', () => {
  const params = { query: 'wind', shuffleSeed: 12497, sortBy: 'popularity', sortDir: 'desc' } as const
  const pages = Array.from({ length: 13 }, (_, page) => ids({ ...params, offset: page * 100, limit: 100 }))
  const all = pages.flat()
  expect(all).toHaveLength(1207)
  expect(new Set(all).size).toBe(1207)
  expect([...all].sort((a, b) => a - b)).toEqual(Array.from({ length: 1207 }, (_, i) => i + 1))
  expect(all.slice(0, 100).some(id => id > 500)).toBe(true)
  expect(ids({ ...params, sortBy: 'filename', sortDir: 'asc', limit: 100 })).toEqual(pages[0])
  expect(ids({ ...params, sortBy: 'duration', sortDir: 'desc', limit: 100 })).toEqual(pages[0])
  expect(ids({ ...params, shuffleSeed: 321, limit: 100 })).not.toEqual(pages[0])
  expect(ids({ ...params, limit: 100 })).toEqual(pages[0])
  expect(searchSounds(db, { ...params, limit: 100 }).map(row => row.id)).toEqual(pages[0])
  expect(ids({ query: 'wind', sortBy: 'popularity', sortDir: 'desc', limit: 3 })).toEqual([1207, 1206, 1205])
})

it('orders a selected subset exactly like the result list, including Shuffle, independent of click order', () => {
  const selected = [100, 4, 800, 9, 500]
  expect(Array.from(orderedSoundSelection(db, selected, 'filename', 'asc')).map(row => row.id)).toEqual([4, 9, 100, 500, 800])
  expect(Array.from(orderedSoundSelection(db, selected, 'popularity', 'desc')).map(row => row.id)).toEqual([800, 500, 100, 9, 4])
  const displayed = [...ids({ query: 'wind', shuffleSeed: 91, limit: 1000 }), ...ids({ query: 'wind', shuffleSeed: 91, limit: 1000, offset: 1000 })]
  const sequence = Array.from(orderedSoundSelection(db, selected, 'popularity', 'desc', 91)).map(row => row.id)
  expect(sequence).toEqual(displayed.filter(id => selected.includes(id)))
  expect(ids({ query: 'wind', shuffleSeed: 91, limit: 1000 })).toEqual(displayed.slice(0, 1000))
})

it('keeps counts, filters, empty results and cursor-based bulk selection independent of shuffle order', () => {
  const params = { query: 'forest', minChannels: 3, shuffleSeed: 0 }
  const all = ids({ ...params, limit: 1000 })
  expect(all).toHaveLength(604)
  expect(countMatchingSounds(db, params)).toBe(604)
  expect(searchSelectionPage(db, params).map(row => row.id)).toEqual([...all].sort((a, b) => a - b))
  expect(searchTablePage(db, params).every(row => row.channels! >= 3)).toBe(true)
  expect(ids({ ...params, query: 'absent' })).toEqual([])
  expect(ids({ ...params, availableOnly: true, channels: 1 })).toEqual([])
})

it('reuses cached ID ordering across pages and count/selection probes without re-shuffling or rematerializing IDs', () => {
  const params = { query: 'wind', shuffleSeed: 120, limit: 50 }
  const first = ids(params)
  const changes = db.prepare('SELECT total_changes() AS n').get()!.n
  countMatchingSounds(db, params)
  searchSelectionPage(db, params)
  ids({ ...params, offset: 50 })
  expect(ids(params)).toEqual(first)
  expect(db.prepare('SELECT total_changes() AS n').get()!.n).toBe(changes)
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT s.id FROM temp.search_shuffle r
    CROSS JOIN sounds s ON s.id=r.sound_id WHERE r.position > 1000 ORDER BY r.position LIMIT 100`).all()
  expect(JSON.stringify(plan)).not.toContain('TEMP B-TREE')
  expect(JSON.stringify(plan)).toContain('INTEGER PRIMARY KEY')
})

it('preserves seeded order after Popularity updates, including updates from another connection', () => {
  const params = { query: 'wind', shuffleSeed: 123, limit: 1000 }
  const first = ids(params)
  db.exec('UPDATE sounds SET popularity=popularity+1 WHERE id=1')
  expect(ids(params)).toEqual(first)
  const writer = new DatabaseSync(dbPathForFolder(root))
  try { writer.exec('UPDATE sounds SET popularity=popularity+1 WHERE id=2') }
  finally { writer.close() }
  expect(ids(params)).toEqual(first)
})

it('refreshes membership after inserts, deletes and metadata changes without reordering unchanged matches', () => {
  const params = { query: 'wind', shuffleSeed: 777, limit: 1000 }
  const first = ids(params)
  db.exec(`INSERT INTO sounds(path,filename,metadata_text) VALUES('/new.wav','new.wav','wind');
    UPDATE sounds SET metadata_text='rain' WHERE id=1; DELETE FROM sounds WHERE id=2;`)
  const refreshed = ids(params)
  expect(refreshed).not.toContain(1)
  expect(refreshed).not.toContain(2)
  const originalIds = new Set(first.filter(id => id !== 1 && id !== 2))
  expect(refreshed.filter(id => originalIds.has(id))).toEqual(first.filter(id => originalIds.has(id)))
  expect(countMatchingSounds(db, params)).toBe(1206)
})

it('uses the same seeded order on read-only reader connections and supports direct end-of-list offsets', () => {
  const params = { query: 'wind', shuffleSeed: 9812, limit: 20, offset: 1187 }
  const last = ids(params)
  const reader = new DatabaseSync(dbPathForFolder(root), { readOnly: true })
  try {
    reader.exec('PRAGMA temp_store=MEMORY; BEGIN')
    expect(searchTablePage(reader, params).map(row => row.id)).toEqual(last)
    expect(last).toHaveLength(20)
    expect(searchTablePage(reader, { ...params, offset: 1207 })).toEqual([])
    reader.exec('COMMIT')
  } finally { reader.close() }
})

it.each([-1, 1.5, 0x100000000, NaN, Infinity, '42', null])('rejects invalid shuffle seed %s', shuffleSeed => {
  expect(() => ids({ query: 'wind', shuffleSeed: shuffleSeed as number })).toThrow('Invalid shuffle seed')
})
