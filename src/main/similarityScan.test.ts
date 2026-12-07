import { afterEach, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { advanceSimilarityScan, beginSimilarityScan, openSimilarityIndex, readSimilarityScan,
  readSignature, saveSignature, saveSimilarityScan, similarityScanPage } from './similarityCore'
import { SIMILARITY_DIMENSIONS } from '../shared/similarity'
import { extendCatalogScan, countCatalogScanSounds } from './catalogScan'
import { similarityIndexVersion } from './similarityCore'

const databases: DatabaseSync[] = [], folders: string[] = []
afterEach(async () => {
  for (const db of databases.splice(0)) db.close()
  for (const folder of folders.splice(0)) {
    expect(dirname(folder)).toBe(tmpdir()); expect(basename(folder).startsWith('slip-scan-')).toBe(true)
    await rm(folder, { recursive: true, force: true })
  }
})
function catalog(): DatabaseSync {
  const db = new DatabaseSync(':memory:'); databases.push(db)
  db.exec('CREATE TABLE sounds(id INTEGER PRIMARY KEY,path TEXT,missing INTEGER DEFAULT 0); CREATE TABLE sound_members(path TEXT PRIMARY KEY);')
  return db
}
async function indexPath(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'slip-scan-')); folders.push(folder); return join(folder, 'index.sqlite')
}
it('resumes at the durable cursor after restart, skips split members/missing rows and snapshots later additions', async () => {
  const source = catalog(), path = await indexPath()
  source.exec("INSERT INTO sounds VALUES(1,'one',0),(3,'three',0),(4,'split-member',0),(5,'missing',1),(9,'nine',0); INSERT INTO sound_members VALUES('split-member');")
  let index = openSimilarityIndex(path), scan = beginSimilarityScan(index, source)
  expect(scan.total).toBe(3); expect(similarityScanPage(source, scan)).toEqual([1, 3, 9])
  scan = advanceSimilarityScan(index, scan, 1, false)
  // The signature can commit just before a crash prevents its cursor update.
  const vector = new Float32Array(SIMILARITY_DIMENSIONS); vector[0] = 1
  saveSignature(index, { id: 3, path: 'three', stamp: 'v1', fingerprint: 'pcm', vector })
  index.close(); index = openSimilarityIndex(path); databases.push(index)
  source.exec("INSERT INTO sounds VALUES(11,'new-after-start',0)")
  scan = beginSimilarityScan(index, source)
  expect(scan.cursor).toBe(1); expect(scan.done).toBe(1)
  expect(similarityScanPage(source, scan)).toEqual([3, 9])
  expect(readSignature(index, 3)?.stamp).toBe('v1')
  scan = advanceSimilarityScan(index, scan, 3, true)
  scan = advanceSimilarityScan(index, scan, 9, false, 'Unreadable source')
  expect(scan.reused).toBe(1); expect(scan.failed).toBe(1)
  expect(similarityScanPage(source, scan)).toEqual([])
  scan = { ...scan, complete: true }; saveSimilarityScan(index, scan)
  const next = beginSimilarityScan(index, source)
  expect(next.cursor).toBe(0); expect(next.total).toBe(4)
  expect(similarityScanPage(source, next)).toEqual([1, 3, 9, 11])
  expect(readSignature(index, 3)?.stamp).toBe('v1')
})
it('walks beyond 20,000 files using bounded keyset pages without keeping the library in memory', async () => {
  const source = catalog(), index = openSimilarityIndex(await indexPath()); databases.push(index)
  source.exec("WITH RECURSIVE n(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM n WHERE id<25001) INSERT INTO sounds(id,path) SELECT id,'audio-'||id FROM n;")
  let scan = beginSimilarityScan(index, source), seen = 0
  expect(scan.total).toBe(25001)
  for (;;) {
    const ids = similarityScanPage(source, scan)
    if (!ids.length) break
    expect(ids.length).toBeLessThanOrEqual(128)
    expect(ids[0]).toBe(scan.cursor + 1)
    seen += ids.length; scan = { ...scan, cursor: ids.at(-1)! }
  }
  expect(seen).toBe(25001)
})
it('refuses a corrupt cursor without restarting or deleting previously saved data', async () => {
  const index = openSimilarityIndex(await indexPath()); databases.push(index)
  index.prepare('INSERT INTO settings VALUES(?,?)').run('full-scan', '{broken')
  expect(() => readSimilarityScan(index)).toThrow('retained')
  expect(index.prepare('SELECT value FROM settings WHERE key=?').get('full-scan')?.value).toBe('{broken')
})

it('extends a paused pass with newly imported logical sounds while retaining signatures and the durable prefix', async () => {
  const source = catalog(), path = await indexPath(), index = openSimilarityIndex(path); databases.push(index)
  source.exec("INSERT INTO sounds VALUES(1,'one',0),(3,'three',0),(9,'nine',0)")
  let scan = beginSimilarityScan(index, source)
  const vector = new Float32Array(SIMILARITY_DIMENSIONS); vector[0] = 1
  saveSignature(index, { id: 1, path: 'one', stamp: 'v1', fingerprint: 'keep', vector })
  scan = advanceSimilarityScan(index, scan, 1, false)
  const token = similarityIndexVersion(index)
  source.exec("INSERT INTO sounds VALUES(12,'new',0),(13,'split.R',0),(14,'missing',1); INSERT INTO sound_members VALUES('split.R')")
  const refreshed = extendCatalogScan(source, scan)
  expect(refreshed).toMatchObject({ cursor: 1, done: 1, total: 4, upperId: 12, complete: false })
  expect(countCatalogScanSounds(source)).toBe(4)
  saveSimilarityScan(index, refreshed)
  expect(beginSimilarityScan(index, source)).toEqual(refreshed)
  expect(similarityScanPage(source, refreshed)).toEqual([3, 9, 12])
  expect(readSignature(index, 1)?.fingerprint).toBe('keep')
  expect(similarityIndexVersion(index)).toBe(token)
  expect(extendCatalogScan(source, refreshed)).toBe(refreshed)
})

it('reopens a completed pass for appended files without resetting counts or confusing library size with historical checks', async () => {
  const source = catalog(), index = openSimilarityIndex(await indexPath()); databases.push(index)
  source.exec("INSERT INTO sounds VALUES(1,'one',0),(2,'two',0)")
  let scan = beginSimilarityScan(index, source)
  scan = advanceSimilarityScan(index, scan, 1, true)
  scan = advanceSimilarityScan(index, scan, 2, false)
  scan = { ...scan, complete: true }; saveSimilarityScan(index, scan)
  source.exec("UPDATE sounds SET missing=1 WHERE id=1; INSERT INTO sounds VALUES(5,'new',0)")
  const refreshed = extendCatalogScan(source, scan)
  expect(refreshed).toMatchObject({ cursor: 2, done: 2, reused: 1, total: 3, upperId: 5, complete: false })
  expect(countCatalogScanSounds(source)).toBe(2)
  saveSimilarityScan(index, refreshed)
  expect(similarityScanPage(source, beginSimilarityScan(index, source))).toEqual([5])
  source.exec('UPDATE sounds SET missing=1 WHERE id=5')
  expect(extendCatalogScan(source, refreshed)).toMatchObject({ cursor: 2, done: 2, total: 2, complete: false })
})
