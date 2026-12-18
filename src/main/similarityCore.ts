import type { SimilarityRelink } from './similarityRelink'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { SIMILARITY_DIMENSIONS, SIMILARITY_FORMAT, SIMILARITY_WINDOW_SECONDS } from '../shared/similarity'
import { audioSourceVersion, indexedAudioFileVersion } from './audioSource'

export { readCatalogScan as readSimilarityScan, saveCatalogScan as saveSimilarityScan,
  beginCatalogScan as beginSimilarityScan, catalogScanPage as similarityScanPage,
  advanceCatalogScan as advanceSimilarityScan } from './catalogScan'

export interface Signature { id: number; path: string; stamp: string; fingerprint: string; vector: Float32Array }

export function normalizeSignature(values: ArrayLike<number>): Float32Array {
  if (values.length !== SIMILARITY_DIMENSIONS) throw new Error('Invalid similarity vector dimensions.')
  let energy = 0
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) throw new Error('Invalid similarity vector values.')
    energy += values[i] ** 2
  }
  if (energy <= 1e-20) throw new Error('The analyzed audio produced an empty signature.')
  const scale = 1 / Math.sqrt(energy)
  const normalized = new Float32Array(values.length)
  for (let i = 0; i < values.length; i++) normalized[i] = values[i] * scale
  return normalized
}

export function similarityWindows(duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Audio duration is unavailable.')
  if (duration <= SIMILARITY_WINDOW_SECONDS) return [0]
  return [0, (duration - SIMILARITY_WINDOW_SECONDS) / 2, duration - SIMILARITY_WINDOW_SECONDS]
}

// Analyze a real channel rather than summing PCM: opposite-phase recordings must not disappear.
export function strongestChannel(bytes: Buffer, channels: number): Float32Array {
  if (!Number.isInteger(channels) || channels < 1 || channels > 32 || bytes.length % (channels * 4))
    throw new Error('Invalid decoded audio channels.')
  const frames = bytes.length / (channels * 4), energies = new Float64Array(channels)
  for (let frame = 0; frame < frames; frame++)
    for (let channel = 0; channel < channels; channel++) {
      const value = bytes.readFloatLE((frame * channels + channel) * 4)
      if (!Number.isFinite(value)) throw new Error('Decoded audio contains invalid samples.')
      energies[channel] += value * value
    }
  let selected = 0
  for (let channel = 1; channel < channels; channel++) if (energies[channel] > energies[selected]) selected = channel
  const result = new Float32Array(frames); let peak = 0
  for (let frame = 0; frame < frames; frame++) {
    result[frame] = bytes.readFloatLE((frame * channels + selected) * 4)
    peak = Math.max(peak, Math.abs(result[frame]))
  }
  if (peak) for (let frame = 0; frame < frames; frame++) result[frame] *= 0.95 / peak
  return result
}

export function openSimilarityIndex(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS signatures(id INTEGER PRIMARY KEY,path TEXT NOT NULL,stamp TEXT NOT NULL,
        fingerprint TEXT NOT NULL,vector BLOB NOT NULL CHECK(length(vector)=${SIMILARITY_DIMENSIONS * 4}));
      CREATE INDEX IF NOT EXISTS signature_ids ON signatures(id);`)
    const row = db.prepare('SELECT value FROM settings WHERE key=?').get('format') as { value: string } | undefined
    if (row && row.value !== SIMILARITY_FORMAT) throw new Error('This similarity index uses a different model format.')
    db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run('format', SIMILARITY_FORMAT)
    // Change the token on every signature mutation, including SQL writes outside
    // saveSignature. A restored/forked database must not reuse a different cache
    // merely because it happens to have the same row count or revision number.
    db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)')
      .run('search_cache_version', randomBytes(16).toString('hex'))
    const cacheVersion = db.prepare("SELECT value FROM settings WHERE key='search_cache_version'").get()?.value
    if (typeof cacheVersion !== 'string' || !/^[a-f0-9]{32}$/.test(cacheVersion))
      db.prepare("UPDATE settings SET value=? WHERE key='search_cache_version'").run(randomBytes(16).toString('hex'))
    for (const operation of ['INSERT', 'UPDATE', 'DELETE']) db.exec(`
      CREATE TRIGGER IF NOT EXISTS search_cache_${operation.toLowerCase()} AFTER ${operation} ON signatures
      BEGIN UPDATE settings SET value=lower(hex(randomblob(16))) WHERE key='search_cache_version'; END;`)
    return db
  } catch (error) { db.close(); throw error }
}

export function similarityIndexVersion(db: DatabaseSync): string {
  const row = db.prepare("SELECT value FROM settings WHERE key='search_cache_version'").get()
  if (typeof row?.value !== 'string' || !/^[a-f0-9]{32}$/.test(row.value))
    throw new Error('The similarity index cache version is invalid. Reopen the library.')
  return row.value
}

export function signatureCount(db: DatabaseSync): number {
  return (db.prepare('SELECT count(*) AS n FROM signatures').get() as { n: number }).n
}

export function readSignature(db: DatabaseSync, id: number): Signature | undefined {
  const row = db.prepare('SELECT * FROM signatures WHERE id=?').get(id) as
    { id: number; path: string; stamp: string; fingerprint: string; vector: Uint8Array } | undefined
  if (!row) return undefined
  const vector = normalizeSignature(new Float32Array(row.vector.buffer.slice(row.vector.byteOffset, row.vector.byteOffset + row.vector.byteLength)))
  return { ...row, vector }
}

export function saveSignature(db: DatabaseSync, signature: Signature): void {
  const vector = normalizeSignature(signature.vector)
  db.prepare('INSERT OR REPLACE INTO signatures(id,path,stamp,fingerprint,vector) VALUES(?,?,?,?,?)')
    .run(signature.id, signature.path, signature.stamp, signature.fingerprint, Buffer.from(vector.buffer))
}

export function currentSimilarityCandidates(
  catalog: DatabaseSync,
  index: DatabaseSync,
  device?: string, relink?: SimilarityRelink
): (id: number) => Promise<string | undefined> {
  const source = catalog.prepare(`SELECT s.path, s.file_key, g.version AS split_version
    FROM sounds s LEFT JOIN sound_groups g ON g.primary_path=s.path
    WHERE s.id=? AND coalesce(s.missing,0)=0
      AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path=s.path)`)
  const signature = index.prepare('SELECT path, stamp FROM signatures WHERE id=?')
  return async (id) => {
    const sound = source.get(id) as { path: string; file_key: string | null; split_version: string | null } | undefined
    if (!sound) return undefined
    const saved = signature.get(id)
    if (!saved || typeof saved.path !== 'string' || typeof saved.stamp !== 'string') return undefined
    // Older catalogs can have an existing analysis before their file key was filled in.
    const indexed = sound.split_version ??
      (device && sound.file_key ? indexedAudioFileVersion(sound.path, device, sound.file_key) : undefined)
    const stamp = indexed ?? await audioSourceVersion(sound.path).catch(() => undefined)
    if (saved.path === sound.path && stamp === saved.stamp) return sound.path
    return relink?.accepts(id, { path: saved.path, stamp: saved.stamp }) ? sound.path : undefined
  }
}
