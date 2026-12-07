import type { DatabaseSync } from 'node:sqlite'
import { SIMILARITY_DIMENSIONS } from '../shared/similarity'
import { normalizeSignature, signatureCount, similarityIndexVersion, type Signature } from './similarityCore'
import { readSimilarityCache, writeSimilarityCache } from './similarityCache'

export type SimilarityLoadPhase = 'load' | 'prepare' | 'save' | 'ready'
type LoadProgress = (done: number, total: number, phase: SimilarityLoadPhase) => void

// ONNX IR 8 / opset 13: scores[N,1] = MatMul(matrix[N,512], query[512,1]).
// This is a fixed arithmetic graph, not an additional learned model or download.
const DOT_GRAPH = 'CAgSDVNsaXAgU291bmQgUFQ6egofCgZtYXRyaXgKBXF1ZXJ5EgZzY29yZXMiBk1hdE11bBIGY29zaW5lWhoKBm1hdHJpeBIQCg4IARIKCgMSAU4KAwiABFoYCgVxdWVyeRIPCg0IARIJCgMIgAQKAggBYhkKBnNjb3JlcxIPCg0IARIJCgMSAU4KAggBQgQKABAN'
type Match = { id: number; score: number }
export interface SimilarityScores { ids: number[]; fingerprints: string[]; scores: Float32Array }
const worse = (a: Match, b: Match): boolean => a.score < b.score || (a.score === b.score && a.id > b.id)

export class SimilarityRanking {
  private values = new Float32Array(0)
  private ids: number[] = []
  private fingerprints: string[] = []
  private positions = new Map<number, number>()
  private loaded = false
  private runtime?: Promise<{ ort: typeof import('onnxruntime-node'); session: import('onnxruntime-node').InferenceSession }>
  cacheWarning?: string
  constructor(private db: DatabaseSync, private cachePath: string) {}

  reserve(rows: number): void {
    if (rows <= this.values.length / SIMILARITY_DIMENSIONS) return
    const capacity = Math.max(rows, this.ids.length + 1024)
    const values = new Float32Array(capacity * SIMILARITY_DIMENSIONS)
    values.set(this.values.subarray(0, this.ids.length * SIMILARITY_DIMENSIONS)); this.values = values
  }
  update(signature: Pick<Signature, 'id' | 'fingerprint' | 'vector'>): void {
    if (!this.loaded) return
    this.store(signature)
  }
  private store(signature: Pick<Signature, 'id' | 'fingerprint' | 'vector'>): void {
    let at = this.positions.get(signature.id)
    if (at === undefined) {
      at = this.ids.length; this.reserve(at + 1); this.positions.set(signature.id, at); this.ids.push(signature.id)
    }
    this.fingerprints[at] = signature.fingerprint
    this.values.set(normalizeSignature(signature.vector), at * SIMILARITY_DIMENSIONS)
  }
  private async initialize(signal: AbortSignal, progress: LoadProgress, cooperate: () => Promise<void>): Promise<void> {
    if (this.loaded) return
    this.cacheWarning = undefined
    const version = { token: similarityIndexVersion(this.db), rows: signatureCount(this.db) }, total = version.rows
    signal.throwIfAborted()
    const cached = await readSimilarityCache(this.cachePath, version, signal,
      (done, count) => progress(done, count, 'load'), cooperate)
    if (cached) {
      this.values = cached.values; this.ids = cached.ids; this.fingerprints = cached.fingerprints; this.positions.clear()
      for (let i = 0; i < this.ids.length; i++) {
        this.positions.set(this.ids[i], i)
        if (i % 8192 === 0) { await cooperate(); signal.throwIfAborted() }
      }
      if (similarityIndexVersion(this.db) !== version.token) throw new Error('Similarity signatures changed while loading. Retry the search.')
      signal.throwIfAborted(); this.loaded = true; progress(total, total, 'ready')
      return
    }
    progress(0, total, 'prepare')
    signal.throwIfAborted()
    this.ids = []; this.positions.clear(); this.fingerprints = []; this.reserve(total)
    let done = 0
    for (const raw of this.db.prepare('SELECT id,fingerprint,vector FROM signatures ORDER BY id').iterate()) {
      const row = raw as unknown as { id: number; fingerprint: string; vector: Uint8Array }
      signal.throwIfAborted()
      if (row.vector.byteLength !== SIMILARITY_DIMENSIONS * 4) throw new Error('A saved similarity signature is invalid. Rescan the library.')
      this.store({ ...row, vector: new Float32Array(row.vector.buffer.slice(row.vector.byteOffset, row.vector.byteOffset + row.vector.byteLength)) })
      if (++done % 512 === 0) { progress(done, total, 'prepare'); await new Promise<void>(resolve => setImmediate(resolve)); await cooperate() }
    }
    signal.throwIfAborted()
    if (done !== total || similarityIndexVersion(this.db) !== version.token)
      throw new Error('Similarity signatures changed while preparing the search cache. Retry the search.')
    try {
      await writeSimilarityCache(this.cachePath, version, { values: this.values, ids: this.ids, fingerprints: this.fingerprints }, signal,
        (done, count) => progress(done, count, 'save'), cooperate)
    } catch (error) {
      signal.throwIfAborted()
      console.warn('Could not save the prepared similarity search cache', error)
      this.cacheWarning = 'Fast search cache could not be saved. This session remains usable; the next launch may rebuild it.'
    }
    if (similarityIndexVersion(this.db) !== version.token) throw new Error('Similarity signatures changed while saving the search cache. Retry the search.')
    signal.throwIfAborted(); this.loaded = true; progress(done, total, 'ready')
  }
  private async session(): Promise<NonNullable<Awaited<typeof this.runtime>>> {
    if (!this.runtime) this.runtime = (async () => {
      const module = await import('onnxruntime-node'), ort = module.default ?? module
      const session = await ort.InferenceSession.create(Buffer.from(DOT_GRAPH, 'base64'),
        { executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1 })
      return { ort, session }
    })().catch(error => { this.runtime = undefined; throw error })
    return this.runtime
  }
  async score(vector: Float32Array, signal: AbortSignal, progress: LoadProgress, cooperate: () => Promise<void>): Promise<SimilarityScores> {
    await this.initialize(signal, progress, cooperate)
    await cooperate(); signal.throwIfAborted()
    if (!this.ids.length) return { ids: [], fingerprints: [], scores: new Float32Array(0) }
    const { ort, session } = await this.session()
    signal.throwIfAborted()
    const result = await session.run({
      matrix: new ort.Tensor('float32', this.values.subarray(0, this.ids.length * SIMILARITY_DIMENSIONS), [this.ids.length, SIMILARITY_DIMENSIONS]),
      query: new ort.Tensor('float32', vector, [SIMILARITY_DIMENSIONS, 1])
    })
    signal.throwIfAborted()
    return { ids: this.ids.slice(), fingerprints: this.fingerprints.slice(), scores: new Float32Array(result.scores.data as Float32Array) }
  }
  async rank(seed: Pick<Signature, 'vector'> & Partial<Pick<Signature, 'id' | 'fingerprint'>>, limit: number, signal: AbortSignal,
    progress: LoadProgress, cooperate: () => Promise<void>,
    accept: (id: number) => boolean | Promise<boolean> = () => true): Promise<Match[]> {
    const { ids, fingerprints, scores } = await this.score(seed.vector, signal, progress, cooperate)
    const heap: Match[] = []
    for (let i = 0; i < scores.length; i++) {
      if (i % 8192 === 0) { await new Promise<void>(resolve => setImmediate(resolve)); await cooperate(); signal.throwIfAborted() }
      if ((seed.id !== undefined && ids[i] === seed.id) ||
          (seed.fingerprint !== undefined && fingerprints[i] === seed.fingerprint) || !Number.isFinite(scores[i])) continue
      const item = { id: ids[i], score: Math.max(-1, Math.min(1, scores[i])) }
      if ((heap.length >= limit && !worse(heap[0], item)) || !await accept(item.id)) continue
      if (heap.length < limit) {
        heap.push(item); let at = heap.length - 1
        while (at > 0) { const parent = (at - 1) >> 1; if (!worse(heap[at], heap[parent])) break; [heap[at], heap[parent]] = [heap[parent], heap[at]]; at = parent }
      } else if (worse(heap[0], item)) {
        heap[0] = item; let at = 0
        for (;;) {
          let child = at * 2 + 1; if (child >= heap.length) break
          if (child + 1 < heap.length && worse(heap[child + 1], heap[child])) child++
          if (!worse(heap[child], heap[at])) break
          [heap[at], heap[child]] = [heap[child], heap[at]]; at = child
        }
      }
    }
    return heap.sort((a, b) => b.score - a.score || a.id - b.id)
  }
}
