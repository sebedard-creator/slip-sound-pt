import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { normalizeSignature, openSimilarityIndex, readSignature, saveSignature,
  signatureCount, similarityWindows, strongestChannel } from './similarityCore'
import { SIMILARITY_DIMENSIONS } from '../shared/similarity'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) {
    expect(dirname(folder)).toBe(tmpdir()); expect(basename(folder).startsWith('slip-similarity-')).toBe(true)
    await rm(folder, { recursive: true, force: true })
  }
})
const basis = (at: number): Float32Array => { const vector = new Float32Array(SIMILARITY_DIMENSIONS); vector[at] = 1; return vector }
async function file(): Promise<string> { const folder = await mkdtemp(join(tmpdir(), 'slip-similarity-')); folders.push(folder); return join(folder, 'signatures.sqlite') }

it('normalizes non-unit embeddings and rejects corrupt, empty and incompatible vectors', () => {
  const vector = basis(0); vector[0] = 4; vector[1] = 3
  expect(Array.from(normalizeSignature(vector)).slice(0, 2)).toEqual([expect.closeTo(.8), expect.closeTo(.6)])
  expect(() => normalizeSignature(new Float32Array(10))).toThrow('dimensions')
  expect(() => normalizeSignature(new Float32Array(SIMILARITY_DIMENSIONS))).toThrow('empty')
  vector[4] = NaN; expect(() => normalizeSignature(vector)).toThrow('values')
})

it('covers the beginning, middle and end of longer media without losing short events at its edges', () => {
  expect(similarityWindows(.25)).toEqual([0])
  expect(similarityWindows(10)).toEqual([0])
  expect(similarityWindows(20)).toEqual([0, 5, 10])
  expect(similarityWindows(720)).toEqual([0, 355, 710])
  expect(() => similarityWindows(NaN)).toThrow()
})

it('retains real opposite-phase audio and includes channels beyond the first eight', () => {
  const stereo = Buffer.alloc(4 * 2 * 3)
  for (let frame = 0; frame < 3; frame++) {
    stereo.writeFloatLE([.2, -.4, .1][frame], frame * 8)
    stereo.writeFloatLE(-[.2, -.4, .1][frame], frame * 8 + 4)
  }
  const original = Buffer.from(stereo)
  expect(Array.from(strongestChannel(stereo, 2))).toEqual([expect.closeTo(.475), expect.closeTo(-.95), expect.closeTo(.2375)])
  expect(stereo).toEqual(original)
  const poly = Buffer.alloc(9 * 4 * 2); poly.writeFloatLE(.3, 8 * 4); poly.writeFloatLE(-.6, 17 * 4)
  expect(Array.from(strongestChannel(poly, 9))).toEqual([expect.closeTo(.475), expect.closeTo(-.95)])
  expect(Array.from(strongestChannel(Buffer.alloc(16), 2))).toEqual([0, 0])
  expect(() => strongestChannel(Buffer.alloc(7), 2)).toThrow('channels')
})

it('persists verified signatures and replaces stale entries', async () => {
  const path = await file(); let db = openSimilarityIndex(path)
  const seed = { id: 1, path: '/bank/seed.wav', stamp: 'v1', fingerprint: 'same-pcm', vector: basis(0) }
  saveSignature(db, seed)
  saveSignature(db, { ...seed, id: 2, path: '/bank/copy.wav' })
  saveSignature(db, { ...seed, id: 3, path: '/bank/other.wav', fingerprint: 'different', vector: basis(1) })
  const vector = basis(0); vector[1] = .2
  saveSignature(db, { ...seed, id: 4, path: '/bank/close.wav', fingerprint: 'close', vector })
  db.close(); db = openSimilarityIndex(path)
  try {
    const restored = readSignature(db, 1)!
    expect(restored.stamp).toBe('v1')
    saveSignature(db, { ...seed, stamp: 'changed', vector: basis(1) })
    expect(signatureCount(db)).toBe(4)
    expect(readSignature(db, 1)!.stamp).toBe('changed')
    expect(readSignature(db, 1)!.vector).toEqual(basis(1))
  } finally { db.close() }
})

it('refuses a different index format without discarding previously analyzed sounds', async () => {
  const path = await file(), db = openSimilarityIndex(path)
  saveSignature(db, { id: 1, path: '/bank/a.wav', stamp: 'v1', fingerprint: 'pcm', vector: basis(0) })
  db.prepare('UPDATE settings SET value=? WHERE key=?').run('different-model', 'format'); db.close()
  expect(() => openSimilarityIndex(path)).toThrow('different model')
})
