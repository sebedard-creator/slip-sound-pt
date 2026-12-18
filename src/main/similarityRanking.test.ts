import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, readFile, writeFile, readdir, mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { currentSimilarityCandidates, openSimilarityIndex, normalizeSignature, readSignature,
  saveSignature, similarityIndexVersion, type Signature } from './similarityCore'
import { SimilarityRanking } from './similarityRanking'
import { SimilarityRelink } from './similarityRelink'
import { audioSourceVersion, indexedSourceVersion } from './audioSource'
import { openDatabase } from './db'
import { reindexFolder, sourceIdentity } from './indexer'
import { SIMILARITY_DIMENSIONS } from '../shared/similarity'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const roots: string[] = [], connections: DatabaseSync[] = []
afterEach(async () => {
  for (const db of connections.splice(0)) db.close()
  for (const root of roots.splice(0)) {
    expect(dirname(root)).toBe(tmpdir()); expect(basename(root).startsWith('slip-rank-')).toBe(true)
    await rm(root, { recursive: true, force: true })
  }
})
async function database(): Promise<{ db: DatabaseSync; cache: string }> {
  const root = await mkdtemp(join(tmpdir(), 'slip-rank-')); roots.push(root)
  const db = openSimilarityIndex(join(root, 'index.sqlite')); connections.push(db); return { db, cache: join(root, 'index.search-cache') }
}
const vector = (index: number): Float32Array => {
  const result = new Float32Array(SIMILARITY_DIMENSIONS)
  for (let i = 0; i < result.length; i++) result[i] = Math.sin((index + 1) * (i + 1) * .17)
  return normalizeSignature(result)
}

it('ranks a text query vector without inventing a source row or excluding duplicate audio fingerprints', async () => {
  const { db, cache } = await database(), value = vector(1)
  for (const id of [1, 2, 3]) saveSignature(db, { id, path: `unrelated-name-${id}`, stamp: 'v1', fingerprint: 'same-audio', vector: value })
  const rank = new SimilarityRanking(db, cache)
  const result = await rank.rank({ vector: value }, 100, new AbortController().signal, () => {}, async () => {})
  expect(result.map(match => match.id)).toEqual([1, 2, 3])
  for (const match of result) expect(match.score).toBeCloseTo(1, 5)
  expect(await rank.rank(readSignature(db, 1)!, 100, new AbortController().signal, () => {}, async () => {})).toEqual([])
})

function rankSignatures(db: DatabaseSync, seed: Signature, limit = 100): { id: number; score: number }[] {
  const rows = db.prepare('SELECT id, vector FROM signatures WHERE id<>? AND fingerprint<>?')
    .all(seed.id, seed.fingerprint) as { id: number; vector: Uint8Array }[]
  return rows.map(row => {
    const values = new Float32Array(row.vector.buffer.slice(row.vector.byteOffset, row.vector.byteOffset + row.vector.byteLength))
    let score = 0
    for (let i = 0; i < values.length; i++) score += seed.vector[i] * values[i]
    return { id: row.id, score: Math.max(-1, Math.min(1, score)) }
  }).sort((a, b) => b.score - a.score || a.id - b.id).slice(0, limit)
}
it('matches exact cosine ranking with native CPU matrix scoring, including updates and added signatures', async () => {
  const { db, cache } = await database()
  for (let id = 1; id <= 40; id++) saveSignature(db, { id, path: `sound-${id}`, stamp: 'v1', fingerprint: `pcm-${id}`, vector: vector(id) })
  const seed = readSignature(db, 1)!, ranking = new SimilarityRanking(db, cache), signal = new AbortController().signal
  const progress = vi.fn()
  const results = await ranking.rank(seed, 10, signal, progress, async () => {})
  expect(progress.mock.calls[0]).toEqual([0, 40, 'prepare'])
  expect(progress.mock.calls.some(call => call[2] === 'save')).toBe(true)
  expect(progress.mock.lastCall).toEqual([40, 40, 'ready'])
  progress.mockClear()
  const expected = rankSignatures(db, seed, 10)
  expect(results.map(row => row.id)).toEqual(expected.map(row => row.id))
  for (let i = 0; i < results.length; i++) expect(results[i].score).toBeCloseTo(expected[i].score, 5)
  const updated = { ...seed, id: 40, fingerprint: 'different-excerpt', vector: seed.vector }
  saveSignature(db, updated); ranking.update(updated)
  const added = { ...seed, id: 41, fingerprint: seed.fingerprint }
  saveSignature(db, added); ranking.update(added)
  const again = await ranking.rank(seed, 10, signal, progress, async () => {})
  expect(progress).not.toHaveBeenCalled()
  expect(again[0].id).toBe(40)
  expect(again.some(row => row.id === 1 || row.id === 41)).toBe(false)
  const eligible = await ranking.rank(seed, 3, signal, () => {}, async () => {}, id => id !== 40 && id !== expected[0].id)
  expect(eligible).toHaveLength(3)
  expect(eligible.some(row => row.id === 40 || row.id === expected[0].id)).toBe(false)
}, 20000)

it('ranks only current catalog signatures after single-file and split-channel replacements', async () => {
  const { db, cache } = await database()
  const folder = dirname(cache), media = join(folder, 'media')
  await mkdir(media)
  const catalog = openDatabase(media)
  connections.push(catalog)
  const files = ['seed.wav', 'changed.wav', 'pair.L.wav', 'pair.R.wav', 'legacy.wav'].map(name => join(media, name))
  const [seedPath, changed, left, right, legacy] = files
  async function writeSound(path: string, sample: number): Promise<void> {
    const wav = Buffer.alloc(48)
    wav.write('RIFF')
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(48000, 24)
    wav.writeUInt32LE(96000, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(4, 40)
    wav.writeInt16LE(sample, 44)
    await writeFile(path, wav)
  }
  await Promise.all(files.map(path => writeSound(path, 1)))
  const { device } = await sourceIdentity(media)
  expect((await reindexFolder(catalog, media)).complete).toBe(true)
  expect(catalog.prepare('SELECT primary_path FROM sound_members WHERE path=?').get(right)?.primary_path).toBe(left)
  const id = catalog.prepare('SELECT id FROM sounds WHERE path=?')

  async function analyzed(path: string): Promise<Signature> {
    const sound = id.get(path) as { id: number }
    return { id: sound.id, path, stamp: await audioSourceVersion(path), fingerprint: path, vector: vector(1) }
  }

  const [seed, single, group, member, old] = await Promise.all([seedPath, changed, left, right, legacy].map(analyzed))
  for (const signature of [seed, single, group, member, old]) saveSignature(db, signature)
  // A remount changes the original device field even when all audio remains identical.
  const priorDevice = String(BigInt(device) + 1n)
  const part = (path: string) => catalog.prepare('SELECT path,file_key FROM sounds WHERE path=?').get(path) as { path: string; file_key: string }
  const previous = { ...group, stamp: indexedSourceVersion([part(left), part(right)], priorDevice) }
  saveSignature(db, previous)
  const relink = new SimilarityRelink(catalog, db, media, String(device), priorDevice + ':1:1')
  expect(relink.accepts(group.id, previous, await audioSourceVersion(left))).toBe(true)
  expect(relink.accepts(group.id, previous, 'different')).toBe(false)
  const ranking = new SimilarityRanking(db, cache)
  const candidate = currentSimilarityCandidates(catalog, db, String(device), relink)
  const signal = new AbortController().signal
  const results = async (): Promise<number[]> =>
    (await ranking.rank(seed, 3, signal, () => {}, async () => {}, async id => !!await candidate(id))).map(match => match.id)
  expect((await results()).sort()).toEqual([single.id, group.id, old.id].sort())

  // Change only the non-primary channel. The primary file key remains unchanged.
  await Promise.all([writeSound(changed, 200), writeSound(right, 300)])
  expect((await reindexFolder(catalog, media)).complete).toBe(true)
  expect(relink.accepts(group.id, previous, await audioSourceVersion(left))).toBe(false)
  catalog.prepare('UPDATE sounds SET file_key=NULL WHERE id=?').run(old.id)
  expect(await results()).toEqual([old.id])

  const renewed = await analyzed(changed)
  saveSignature(db, renewed)
  ranking.update(renewed)
  expect((await results()).sort()).toEqual([single.id, old.id].sort())
}, 20000)

async function fixture(rows = 40): Promise<Awaited<ReturnType<typeof database>> & { seed: NonNullable<ReturnType<typeof readSignature>> }> {
  const source = await database()
  source.db.exec('BEGIN')
  for (let id = 1; id <= rows; id++) saveSignature(source.db, { id, path: `${id}.wav`, stamp: 'v1', fingerprint: `pcm-${id}`, vector: vector(id) })
  source.db.exec('COMMIT')
  return { ...source, seed: readSignature(source.db, 1)! }
}

it('reopens the prepared matrix after restart without reading or normalizing SQLite vectors', async () => {
  const { db, cache, seed } = await fixture()
  const signal = new AbortController().signal
  const first = await new SimilarityRanking(db, cache).rank(seed, 10, signal, () => {}, async () => {})
  const token = similarityIndexVersion(db)
  db.close(); connections.splice(connections.indexOf(db), 1)
  const reopened = openSimilarityIndex(join(dirname(cache), 'index.sqlite')); connections.push(reopened)
  expect(similarityIndexVersion(reopened)).toBe(token)
  const prepare = vi.spyOn(reopened, 'prepare'), progress = vi.fn()
  const result = await new SimilarityRanking(reopened, cache).rank(seed, 10, signal, progress, async () => {})
  expect(result).toEqual(first)
  expect(progress.mock.calls[0]).toEqual([0, 40, 'load'])
  expect(progress.mock.calls.some(call => ['prepare', 'save'].includes(call[2]))).toBe(false)
  expect(prepare.mock.calls.some(([sql]) => sql.includes('SELECT id,fingerprint,vector'))).toBe(false)
}, 20000)

it('invalidates snapshots on raw updates and same-count delete/insert changes', async () => {
  const { db, cache, seed } = await fixture()
  const signal = new AbortController().signal
  await new SimilarityRanking(db, cache).rank(seed, 10, signal, () => {}, async () => {})
  const token = similarityIndexVersion(db)
  db.prepare('UPDATE signatures SET fingerprint=? WHERE id=2').run(seed.fingerprint)
  expect(similarityIndexVersion(db)).not.toBe(token)
  let progress = vi.fn()
  let result = await new SimilarityRanking(db, cache).rank(seed, 10, signal, progress, async () => {})
  expect(result.map(row => row.id)).toEqual(rankSignatures(db, seed, 10).map(row => row.id))
  expect(progress.mock.calls[0][2]).toBe('prepare')
  const updated = similarityIndexVersion(db)
  db.exec('DELETE FROM signatures WHERE id=40')
  saveSignature(db, { ...seed, id: 41, fingerprint: 'replacement', path: '41.wav' })
  expect(similarityIndexVersion(db)).not.toBe(updated)
  progress = vi.fn()
  result = await new SimilarityRanking(db, cache).rank(seed, 10, signal, progress, async () => {})
  expect(result[0].id).toBe(41)
  expect(progress.mock.calls[0][2]).toBe('prepare')
}, 20000)

it.each(['payload', 'truncated'] as const)('rebuilds a %s cache without changing saved signatures or rankings', async damage => {
  const { db, cache, seed } = await fixture()
  const signal = new AbortController().signal
  const first = await new SimilarityRanking(db, cache).rank(seed, 10, signal, () => {}, async () => {})
  const bytes = await readFile(cache), token = similarityIndexVersion(db)
  bytes[bytes.length - 1] ^= 0x40
  await writeFile(cache, damage === 'payload' ? bytes : bytes.subarray(0, 17))
  const progress = vi.fn()
  expect(await new SimilarityRanking(db, cache).rank(seed, 10, signal, progress, async () => {})).toEqual(first)
  expect(similarityIndexVersion(db)).toBe(token)
  expect(progress.mock.calls.some(call => call[2] === 'prepare')).toBe(true)
  const next = vi.fn()
  await new SimilarityRanking(db, cache).rank(seed, 10, signal, next, async () => {})
  expect(next.mock.calls.some(call => call[2] === 'prepare')).toBe(false)
}, 20000)

it('cancels persistent loading without replacing the valid cache or falling back to a long rebuild', async () => {
  const { db, cache, seed } = await fixture(520)
  await new SimilarityRanking(db, cache).rank(seed, 5, new AbortController().signal, () => {}, async () => {})
  const bytes = await readFile(cache), controller = new AbortController(), progress = vi.fn((done, _total, phase) => {
    if (phase === 'load' && done > 0) controller.abort(new Error('Canceled persistent load'))
  })
  await expect(new SimilarityRanking(db, cache).rank(seed, 5, controller.signal, progress, async () => {})).rejects.toThrow('Canceled persistent load')
  expect(progress.mock.calls.some(call => call[2] === 'prepare')).toBe(false)
  expect(await readFile(cache)).toEqual(bytes)
}, 20000)

it('never publishes a partially saved cache when preparation is cancelled', async () => {
  const { db, cache, seed } = await fixture()
  const controller = new AbortController()
  await expect(new SimilarityRanking(db, cache).rank(seed, 5, controller.signal, (_done, _total, phase) => {
    if (phase === 'save') controller.abort(new Error('Canceled cache save'))
  }, async () => {})).rejects.toThrow('Canceled cache save')
  expect((await readdir(dirname(cache))).some(name => name.endsWith('.partial') || name.endsWith('.search-cache'))).toBe(false)
  const progress = vi.fn()
  await new SimilarityRanking(db, cache).rank(seed, 5, new AbortController().signal, progress, async () => {})
  expect(progress.mock.calls.some(call => call[2] === 'save')).toBe(true)
}, 20000)

it('keeps search usable and reports a nonfatal warning when the prepared cache cannot be saved', async () => {
  const { db, cache, seed } = await fixture()
  await mkdir(cache)
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const ranking = new SimilarityRanking(db, cache)
    const result = await ranking.rank(seed, 5, new AbortController().signal, () => {}, async () => {})
    expect(result.map(row => row.id)).toEqual(rankSignatures(db, seed, 5).map(row => row.id))
    expect(ranking.cacheWarning).toContain('could not be saved')
    expect((await readdir(dirname(cache))).some(name => name.endsWith('.partial'))).toBe(false)
  } finally { warning.mockRestore() }
}, 20000)

it('refuses a source index that changes during persistent loading', async () => {
  const { db, cache, seed } = await fixture()
  const signal = new AbortController().signal
  await new SimilarityRanking(db, cache).rank(seed, 5, signal, () => {}, async () => {})
  let changed = false
  await expect(new SimilarityRanking(db, cache).rank(seed, 5, signal, (done, _total, phase) => {
    if (!changed && phase === 'load' && done > 0) { changed = true; db.exec("UPDATE signatures SET fingerprint='changed' WHERE id=2") }
  }, async () => {})).rejects.toThrow('changed while loading')
  const result = await new SimilarityRanking(db, cache).rank(seed, 5, signal, () => {}, async () => {})
  expect(result.map(row => row.id)).toEqual(rankSignatures(db, seed, 5).map(row => row.id))
}, 20000)

it('cleans interrupted cache files from exited processes while preserving live writers and unrelated files', async () => {
  const { db, cache, seed } = await fixture()
  const owner = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', windowsHide: true })
  await once(owner, 'close')
  const dead = `${cache}.${owner.pid}.${randomUUID()}.partial`
  const live = `${cache}.${process.pid}.${randomUUID()}.partial`
  const unrelated = join(dirname(cache), 'source.wav')
  await writeFile(dead, 'interrupted derivative'); await writeFile(live, 'active writer'); await writeFile(unrelated, 'keep audio')
  await new SimilarityRanking(db, cache).rank(seed, 5, new AbortController().signal, () => {}, async () => {})
  await expect(readFile(dead)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(live, 'utf8')).toBe('active writer')
  expect(await readFile(unrelated, 'utf8')).toBe('keep audio')
}, 20000)

it('cancels an incomplete cache load and builds it correctly on the next request', async () => {
  const { db, cache } = await database()
  db.exec('BEGIN')
  for (let id = 1; id <= 520; id++) saveSignature(db, { id, path: `${id}`, stamp: 'v1', fingerprint: `${id}`, vector: vector(id) })
  db.exec('COMMIT')
  const ranking = new SimilarityRanking(db, cache), seed = readSignature(db, 1)!, controller = new AbortController()
  await expect(ranking.rank(seed, 5, controller.signal, done => { if (done >= 512) controller.abort(new Error('Canceled')) }, async () => {})).rejects.toThrow('Canceled')
  const progress = vi.fn()
  const result = await ranking.rank(seed, 5, new AbortController().signal, progress, async () => {})
  expect(progress.mock.calls[0]).toEqual([0, 520, 'prepare'])
  expect(progress.mock.lastCall).toEqual([520, 520, 'ready'])
  expect(result.map(row => row.id)).toEqual(rankSignatures(db, seed, 5).map(row => row.id))
}, 20000)
