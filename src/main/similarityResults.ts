import type { SimilarityRelink } from './similarityRelink'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { buildOrderByClause, getSoundByPath } from './db'
import { indexedAudioFileVersion } from './audioSource'
import { currentSimilarityCandidates } from './similarityCore'
import type { SimilarityScores } from './similarityRanking'
import { SIMILARITY_PAGE_SIZE, type SimilarityPageRequest, type SimilarityResultPage } from '../shared/similarity'

export function similarityPageRequest(value: unknown): SimilarityPageRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid CLAP results page.')
  const input = value as SimilarityPageRequest
  if (typeof input.session !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.session) ||
      (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0)) ||
      (input.edge !== undefined && input.edge !== 'start' && input.edge !== 'end') ||
      (input.edge !== undefined && input.offset !== undefined) ||
      (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 1000)) ||
      (input.sortDir !== undefined && input.sortDir !== 'asc' && input.sortDir !== 'desc') ||
      (input.sortBy !== undefined && !buildOrderByClause(input.sortBy, input.sortDir)) ||
      (input.refresh !== undefined && typeof input.refresh !== 'boolean')) throw new Error('Invalid CLAP results page.')
  return input
}

// Only IDs, scores and represented-audio identities are retained. Full catalog
// rows are hydrated by bounded pages; the model is never rerun while scrolling.
export class SimilarityResults {
  readonly session = randomUUID()
  private closed = false
  private building = false
  private orderKey?: string
  private total = 0
  private currentPath: ReturnType<typeof currentSimilarityCandidates>
  constructor(private catalog: DatabaseSync, private index: DatabaseSync, indexPath: string, private device?: string, relink?: SimilarityRelink) {
    if (!(catalog.prepare('PRAGMA database_list').all() as { name: string }[]).some(db => db.name === 'clap_index')) {
      catalog.prepare('ATTACH DATABASE ? AS clap_index').run(indexPath)
      catalog.exec('PRAGMA temp_store=MEMORY')
    }
    catalog.function('clap_matches', { deterministic: true }, (path, key, oldPath, stamp) => {
      if (!device || typeof path !== 'string' || typeof key !== 'string' ||
          typeof oldPath !== 'string' || typeof stamp !== 'string') return 0
      return Number(relink ? relink.single(path, key, oldPath, stamp)
        : path === oldPath && indexedAudioFileVersion(path, device, key) === stamp)
    })
    this.drop()
    catalog.exec(`CREATE TEMP TABLE clap_scored(id INTEGER PRIMARY KEY,score REAL NOT NULL,fingerprint TEXT NOT NULL);
      CREATE TEMP TABLE clap_results(id INTEGER PRIMARY KEY,path TEXT NOT NULL,score REAL NOT NULL,fingerprint TEXT NOT NULL);
      CREATE TEMP TABLE clap_order(position INTEGER PRIMARY KEY,sound_id INTEGER NOT NULL UNIQUE);`)
    this.currentPath = currentSimilarityCandidates(catalog, index, device, relink)
  }
  private assertOpen(): void { if (this.closed) throw new Error('This CLAP search expired. Run the description again.') }
  private drop(): void {
    this.catalog.exec('DROP TABLE IF EXISTS temp.clap_order; DROP TABLE IF EXISTS temp.clap_results; DROP TABLE IF EXISTS temp.clap_scored;')
  }
  async build(values: SimilarityScores, signal: AbortSignal, cooperate: () => Promise<void>, progress: (done: number, total: number) => void): Promise<void> {
    this.assertOpen(); this.building = true
    this.catalog.exec('BEGIN')
    try {
      const insert = this.catalog.prepare('INSERT INTO temp.clap_scored VALUES(?,?,?)')
      for (let i = 0; i < values.ids.length; i++) {
        if (i % 2048 === 0) { progress(i, values.ids.length); await new Promise<void>(resolve => setImmediate(resolve)); await cooperate(); signal.throwIfAborted(); this.assertOpen() }
        const score = values.scores[i]
        if (Number.isFinite(score)) insert.run(values.ids[i], Math.max(-1, Math.min(1, score)), values.fingerprints[i])
      }
      this.catalog.prepare(`INSERT INTO temp.clap_results
        SELECT r.id,s.path,r.score,r.fingerprint FROM temp.clap_scored r
        JOIN sounds s ON s.id=r.id JOIN clap_index.signatures sig ON sig.id=r.id
        LEFT JOIN sound_groups g ON g.primary_path=s.path
        WHERE coalesce(s.missing,0)=0 AND sig.fingerprint=r.fingerprint
          AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path=s.path)
          AND CASE WHEN g.version IS NOT NULL THEN 1
            WHEN ?=1 AND nullif(s.file_key,'') IS NOT NULL THEN clap_matches(s.path,s.file_key,sig.path,sig.stamp) ELSE 1 END`)
        .run(this.device ? 1 : 0)
      const legacy = this.catalog.prepare(`SELECT r.id FROM temp.clap_results r JOIN sounds s ON s.id=r.id
        JOIN clap_index.signatures sig ON sig.id=r.id LEFT JOIN sound_groups g ON g.primary_path=s.path
        WHERE (g.version IS NOT NULL AND (g.version<>sig.stamp OR sig.path<>s.path))
          OR (g.version IS NULL AND (?=0 OR nullif(s.file_key,'') IS NULL))`)
        .all(this.device ? 1 : 0) as { id: number }[]
      const remove = this.catalog.prepare('DELETE FROM temp.clap_results WHERE id=?')
      for (let i = 0; i < legacy.length; i++) {
        if (i % 128 === 0) { await cooperate(); signal.throwIfAborted(); this.assertOpen() }
        if (!await this.currentPath(legacy[i].id)) remove.run(legacy[i].id)
      }
      signal.throwIfAborted(); this.assertOpen()
      this.catalog.exec('COMMIT')
      progress(values.ids.length, values.ids.length)
    } catch (error) { this.catalog.exec('ROLLBACK'); throw error }
    finally {
      this.building = false
      if (this.closed) this.drop()
      else this.catalog.exec('DROP TABLE IF EXISTS temp.clap_scored')
    }
  }
  private sort(request: SimilarityPageRequest): void {
    const key = JSON.stringify([request.sortBy ?? null, request.sortDir ?? 'desc'])
    if (this.orderKey === key && !request.refresh) return
    this.catalog.exec('BEGIN')
    try {
      this.catalog.exec('DELETE FROM temp.clap_order')
      const order = buildOrderByClause(request.sortBy, request.sortDir) || ' ORDER BY r.score DESC,r.id ASC'
      this.catalog.exec(`INSERT INTO temp.clap_order(sound_id)
        SELECT r.id FROM temp.clap_results r JOIN sounds s ON s.id=r.id AND s.path=r.path
        WHERE coalesce(s.missing,0)=0 AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path=s.path)${order}`)
      this.total = (this.catalog.prepare('SELECT count(*) AS n FROM temp.clap_order').get() as { n: number }).n
      this.catalog.exec('COMMIT'); this.orderKey = key
    } catch (error) { this.catalog.exec('ROLLBACK'); throw error }
  }
  async page(value: unknown): Promise<SimilarityResultPage> {
    const request = similarityPageRequest(value)
    this.assertOpen()
    if (request.session !== this.session) throw new Error('This CLAP search expired. Run the description again.')
    this.sort(request)
    const limit = request.limit ?? SIMILARITY_PAGE_SIZE
    const offset = request.edge === 'end' ? Math.max(0, this.total - limit) : request.edge === 'start' ? 0 : Math.min(request.offset ?? 0, this.total)
    const entries = this.catalog.prepare(`SELECT o.position,r.id,r.path,r.score,r.fingerprint
      FROM temp.clap_order o JOIN temp.clap_results r ON r.id=o.sound_id
      WHERE o.position>? ORDER BY o.position LIMIT ?`).all(offset, limit) as
      { position: number; id: number; path: string; score: number; fingerprint: string }[]
    const signature = this.index.prepare('SELECT path,fingerprint FROM signatures WHERE id=?')
    const matches: SimilarityResultPage['matches'] = []
    for (const entry of entries) {
      this.assertOpen()
      const path = await this.currentPath(entry.id)
      this.assertOpen()
      const saved = signature.get(entry.id) as { path: string; fingerprint: string } | undefined
      const row = path && getSoundByPath(this.catalog, path)
      if (!row || row.id !== entry.id || path !== entry.path || saved?.fingerprint !== entry.fingerprint)
        throw new Error('Ranked audio changed since this search. Run the CLAP description again.')
      matches.push({ row, score: entry.score, position: entry.position - 1 })
    }
    const nextOffset = offset + entries.length
    return { matches, page: { session: this.session, offset, nextOffset, total: this.total, hasMore: nextOffset < this.total } }
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    if (!this.building) this.drop()
  }
}
