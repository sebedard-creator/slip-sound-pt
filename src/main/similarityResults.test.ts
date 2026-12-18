import { afterEach, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase, insertSounds } from './db'
import { indexedAudioFileVersion } from './audioSource'
import { SimilarityRelink } from './similarityRelink'
import { openSimilarityIndex, saveSignature, similarityIndexVersion, currentSimilarityCandidates } from './similarityCore'
import { SimilarityResults, similarityPageRequest } from './similarityResults'
import type { SimilarityScores } from './similarityRanking'

const roots: string[] = [], databases: DatabaseSync[] = [], results: SimilarityResults[] = []
afterEach(async () => {
  for (const result of results.splice(0)) result.close()
  for (const db of databases.splice(0)) db.close()
  for (const root of roots.splice(0)) {
    expect(dirname(root)).toBe(tmpdir()); expect(basename(root).startsWith('slip-result-pages-')).toBe(true)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
async function fixture(count = 1005): Promise<{ writer: DatabaseSync; catalog: DatabaseSync; index: DatabaseSync; indexPath: string; scores: SimilarityScores }> {
  const root = await mkdtemp(join(tmpdir(), 'slip-result-pages-')); roots.push(root)
  const filename = join(root, 'catalog.sqlite'), indexPath = join(root, 'index.sqlite')
  const writer = openDatabase(root, filename), index = openSimilarityIndex(indexPath); databases.push(writer, index)
  const vector = new Float32Array(512); vector[0] = 1
  const rows = Array.from({ length: count }, (_, i) => ({
    path: join(root, `source-${i + 1}.wav`), filename: `${String(count - i).padStart(6, '0')}.wav`,
    duration: i, channels: 2, sample_rate: 48000, filesize: 100, category: 'Test', subcategory: null,
    confidence: 0, matched_terms: [], folder: '', fileKey: `file-key-${i + 1}`, metadata: { description: `Sound ${i + 1}` }
  }))
  insertSounds(writer, rows)
  index.exec('BEGIN')
  for (const [i, row] of rows.entries()) saveSignature(index, { id: i + 1, path: row.path,
    stamp: indexedAudioFileVersion(row.path, '7', row.fileKey), fingerprint: `audio-${i + 1}`, vector })
  index.exec('COMMIT')
  const catalog = new DatabaseSync(filename, { readOnly: true }); databases.push(catalog)
  return { writer, catalog, index, indexPath, scores: {
    ids: rows.map((_, i) => i + 1), fingerprints: rows.map((_, i) => `audio-${i + 1}`),
    scores: Float32Array.from(rows, (_, i) => 1 - i / Math.max(1, count))
  } }
}
async function prepare(f?: Awaited<ReturnType<typeof fixture>>): Promise<SimilarityResults> {
  f ??= await fixture()
  const result = new SimilarityResults(f.catalog, f.index, f.indexPath, '7'); results.push(result)
  await result.build(f.scores, new AbortController().signal, async () => {}, () => {})
  return result
}

it('recovers legacy signatures after a relink without changing vectors or the ranking cache', async () => {
  const f = await fixture(6)
  const root = dirname(f.indexPath)
  const path = join(root, 'source-1.wav')
  const oldPath = join(root, 'old-volume', 'source-6.wav')
  f.index.prepare('UPDATE signatures SET path=?,stamp=? WHERE id=6')
    .run(oldPath, indexedAudioFileVersion(oldPath, '7', 'file-key-6'))
  const before = f.index.prepare('SELECT * FROM signatures ORDER BY id').all()
  const token = similarityIndexVersion(f.index)
  const relink = new SimilarityRelink(f.catalog, f.index, root, '42', undefined, true)
  const seed = { path, stamp: indexedAudioFileVersion(path, '7', 'file-key-1') }
  expect(relink.accepts(1, seed, indexedAudioFileVersion(path, '42', 'file-key-1'))).toBe(true)
  expect(relink.accepts(1, seed, indexedAudioFileVersion(path, '42', 'changed'))).toBe(false)
  expect(relink.accepts(1, { ...seed, path: join(root, 'unrelated.wav') })).toBe(false)
  f.writer.exec("UPDATE sounds SET file_key='changed' WHERE id=2; UPDATE sounds SET missing=1 WHERE id=3")
  const restored = new SimilarityRelink(f.catalog, f.index, root, '43', undefined, false)
  const candidate = currentSimilarityCandidates(f.catalog, f.index, '43', restored)
  expect(await candidate(1)).toBe(path)
  expect(await candidate(2)).toBeUndefined()
  const result = new SimilarityResults(f.catalog, f.index, f.indexPath, '43', restored)
  results.push(result)
  await result.build(f.scores, new AbortController().signal, async () => {}, () => {})
  const page = await result.page({ session: result.session })
  expect(page.matches.map(match => match.row.id)).toEqual([1, 4, 5, 6])
  expect(similarityIndexVersion(f.index)).toBe(token)
  expect(f.index.prepare('SELECT * FROM signatures ORDER BY id').all()).toEqual(before)
})

it('pages all ranked results beyond 100 without duplicates or gaps, with direct first/last access', async () => {
  const result = await prepare()
  let page = await result.page({ session: result.session }), ids: number[] = []
  expect(page.matches).toHaveLength(100); expect(page.page.total).toBe(1005)
  for (;;) {
    ids.push(...page.matches.map(match => match.row.id))
    if (!page.page.hasMore) break
    page = await result.page({ session: result.session, offset: page.page.nextOffset })
  }
  expect(ids).toEqual(Array.from({ length: 1005 }, (_, i) => i + 1))
  expect((await result.page({ session: result.session, edge: 'end' })).matches.at(-1)?.row.id).toBe(1005)
  expect((await result.page({ session: result.session, edge: 'start' })).matches[0].row.id).toBe(1)
})

it('sorts metadata across the complete query while retaining the original relevance scores', async () => {
  const result = await prepare()
  const sorted = await result.page({ session: result.session, sortBy: 'filename', sortDir: 'asc' })
  expect(sorted.matches[0].row.id).toBe(1005)
  expect(sorted.matches[0].score).toBeCloseTo(1 / 1005)
  const last = await result.page({ session: result.session, sortBy: 'filename', sortDir: 'asc', edge: 'end' })
  expect(last.matches.at(-1)?.row.id).toBe(1)
  const relevance = await result.page({ session: result.session })
  expect(relevance.matches[0].row.id).toBe(1)
})

it('excludes missing sources, physical split members and outdated signatures before counting pages', async () => {
  const f = await fixture(8)
  f.writer.exec(`UPDATE sounds SET missing=1 WHERE id=1;
    INSERT INTO sound_members(path,primary_path) SELECT path,(SELECT path FROM sounds WHERE id=8) FROM sounds WHERE id=2;
    UPDATE sounds SET file_key='changed' WHERE id=3;`)
  const result = await prepare(f), page = await result.page({ session: result.session })
  expect(page.page.total).toBe(5)
  expect(page.matches.map(match => match.row.id)).toEqual([4, 5, 6, 7, 8])
})

it('freezes query membership during new analysis and rejects a changed represented sound instead of reusing its old score', async () => {
  const f = await fixture(5), result = await prepare(f)
  const vector = new Float32Array(512); vector[0] = 1
  const path = (f.index.prepare('SELECT path FROM signatures WHERE id=3').get() as { path: string }).path
  saveSignature(f.index, { id: 3, path, stamp: indexedAudioFileVersion(path, '7', 'file-key-3'), fingerprint: 'replacement-audio', vector })
  await expect(result.page({ session: result.session, offset: 2 })).rejects.toThrow('changed')
})

it('cancels result preparation without altering catalog or signature data and expires closed query tokens', async () => {
  const f = await fixture(10), controller = new AbortController()
  const result = new SimilarityResults(f.catalog, f.index, f.indexPath, '7'); results.push(result)
  await expect(result.build(f.scores, controller.signal, async () => { controller.abort(new Error('Canceled')) }, () => {})).rejects.toThrow('Canceled')
  expect(f.writer.prepare('SELECT count(*) AS n FROM sounds').get()?.n).toBe(10)
  expect(f.index.prepare('SELECT count(*) AS n FROM signatures').get()?.n).toBe(10)
  result.close()
  await expect(result.page({ session: result.session })).rejects.toThrow('expired')
})

it.each([
  null, {}, { session: 'wrong' }, { session: '12345678-1234-1234-1234-123456789abc', offset: -1 },
  { session: '12345678-1234-1234-1234-123456789abc', limit: 1001 },
  { session: '12345678-1234-1234-1234-123456789abc', sortBy: 'filename; DROP TABLE sounds' },
  { session: '12345678-1234-1234-1234-123456789abc', edge: 'end', offset: 1 },
  { session: '12345678-1234-1234-1234-123456789abc', refresh: 'yes' }
])('rejects invalid or unbounded page requests: %j', value => { expect(() => similarityPageRequest(value)).toThrow('Invalid') })
