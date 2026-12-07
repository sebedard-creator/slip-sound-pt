import { DatabaseSync } from 'node:sqlite'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getSoundByPath, insertSounds, openDatabase, searchSounds, type InsertableSound } from './db'
import { clearSyncPoints, saveSyncPoint, savedSyncPoint } from './syncPoints'

let root: string, path: string, filename: string, db: DatabaseSync, entry: InsertableSound
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ss-sync-point-'))
  path = join(root, 'sound.wav'); filename = join(root, 'catalog.sqlite')
  await writeFile(path, Buffer.alloc(100))
  const stamp = await lstat(path, { bigint: true })
  entry = { path, filename: 'sound.wav', duration: 2, channels: 1, sample_rate: 48000, filesize: 100,
    category: 'Room', subcategory: null, confidence: 1, matched_terms: [], folder: '',
    fileKey: `${stamp.ino}:${stamp.size}:${stamp.mtimeNs}:${stamp.ctimeNs}` }
  db = openDatabase(root, filename); insertSounds(db, [entry])
})
afterEach(async () => { db.close(); await rm(root, { recursive: true, force: true }) })
const row = () => getSoundByPath(db, path)!

it('persists a sample-accurate point after reopening, replaces it and removes it without writing media', async () => {
  const original = await readFile(path)
  expect(await saveSyncPoint(db, row().id, path, 0)).toEqual({ sample: 0, sampleRate: 48000 })
  await saveSyncPoint(db, row().id, path, 1.2345)
  db.close(); db = openDatabase(root, filename)
  expect(await savedSyncPoint(db, path)).toEqual({ sample: 59256, sampleRate: 48000 })
  expect(searchSounds(db, { query: 'sound' })[0].syncPoint).toEqual(row().syncPoint)
  await saveSyncPoint(db, row().id, path, null)
  expect(await savedSyncPoint(db, path)).toBeUndefined()
  expect(await readFile(path)).toEqual(original)
})

it('retains an unchanged reindex and clears the point for changed source media', async () => {
  await saveSyncPoint(db, row().id, path, 1)
  insertSounds(db, [entry])
  expect(row().syncPoint?.sample).toBe(48000)
  await writeFile(path, Buffer.alloc(102))
  await expect(savedSyncPoint(db, path)).rejects.toThrow('source changed')
  await expect(saveSyncPoint(db, row().id, path, .5)).rejects.toThrow('source changed')
  const stamp = await lstat(path, { bigint: true })
  insertSounds(db, [{ ...entry, fileKey: `${stamp.ino}:${stamp.size}:${stamp.mtimeNs}:${stamp.ctimeNs}` }])
  expect(row().syncPoint).toBeUndefined()
})

it.each([-1, NaN, Infinity, 2.001])('rejects invalid times and preserves the previous saved point: %s', async seconds => {
  await saveSyncPoint(db, row().id, path, .5)
  await expect(saveSyncPoint(db, row().id, path, seconds)).rejects.toThrow('inside an indexed sound')
  expect(row().syncPoint?.sample).toBe(24000)
  await expect(saveSyncPoint(db, row().id + 1, path, 0)).rejects.toThrow('selected library sound changed')
})

it('adds the nullable column to an old catalog without changing existing sounds', () => {
  const oldFile = join(root, 'old.sqlite'), old = new DatabaseSync(oldFile)
  old.exec(`CREATE TABLE sounds (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL,
    filename TEXT NOT NULL, duration REAL, channels INTEGER, sample_rate INTEGER, filesize INTEGER);
    INSERT INTO sounds(path, filename, duration, channels) VALUES ('/old/a.wav','a.wav',2,1);`)
  old.close()
  const migrated = openDatabase('/old', oldFile)
  try { expect(getSoundByPath(migrated, '/old/a.wav')).toMatchObject({ duration: 2, channels: 1 })
    expect(getSoundByPath(migrated, '/old/a.wav')?.syncPoint).toBeUndefined()
  } finally { migrated.close() }
})

it('clears only selected points atomically without opening or changing source media', async () => {
  const secondPath = join(root, 'second.wav')
  insertSounds(db, [{ ...entry, path: secondPath, filename: 'second.wav' }])
  const first = row(), second = getSoundByPath(db, secondPath)!
  await saveSyncPoint(db, first.id, path, .5)
  db.prepare('UPDATE sounds SET sync_point_sample=12000 WHERE id=?').run(second.id)
  const original = await readFile(path)
  clearSyncPoints(db, [{ id: first.id, path }])
  expect(row().syncPoint).toBeUndefined()
  expect(getSoundByPath(db, secondPath)?.syncPoint?.sample).toBe(12000)
  await saveSyncPoint(db, first.id, path, 1)
  expect(() => clearSyncPoints(db, [{ id: first.id, path }, { id: second.id, path: '/wrong.wav' }])).toThrow('selected library sounds changed')
  expect(row().syncPoint?.sample).toBe(48000)
  expect(getSoundByPath(db, secondPath)?.syncPoint?.sample).toBe(12000)
  clearSyncPoints(db, [{ id: first.id, path }, { id: second.id, path: secondPath }])
  expect(row().syncPoint).toBeUndefined()
  expect(getSoundByPath(db, secondPath)?.syncPoint).toBeUndefined()
  expect(await readFile(path)).toEqual(original)
  db.close(); db = openDatabase(root, filename)
  expect(getSoundByPath(db, secondPath)?.syncPoint).toBeUndefined()
})

it.each([[], [{ id: -1, path: '/x' }], [{ id: 1, path: '' }], [{ id: 1, path: '/x' }, { id: 1, path: '/x' }]].map(selection => ({ selection })))(
  'rejects invalid clear selections without changing saved points: %j', async ({ selection }) => {
    await saveSyncPoint(db, row().id, path, 1)
    expect(() => clearSyncPoints(db, selection)).toThrow('Select valid library sounds')
    expect(row().syncPoint?.sample).toBe(48000)
  })
