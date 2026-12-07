import type { DatabaseSync } from 'node:sqlite'
import { lstat } from 'node:fs/promises'
import { audioFileKey } from './audioSource'
import { getSoundByPath, invalidateSearchCache } from './db'
import type { SourceSyncPoint } from '../shared/syncPoint'

async function unchangedSource(db: DatabaseSync, path: string): Promise<string> {
  const saved = db.prepare('SELECT file_key FROM sounds WHERE path=?').get(path)
  const info = await lstat(path, { bigint: true })
  const key = audioFileKey(info)
  if (!info.isFile() || info.isSymbolicLink() || !saved?.file_key || saved.file_key !== key)
    throw new Error('The Sync Point source changed. Update Library and set the point again.')
  return key
}

export async function saveSyncPoint(db: DatabaseSync, id: number, path: string, seconds: number | null): Promise<SourceSyncPoint | null> {
  const row = getSoundByPath(db, path)
  if (!row || row.id !== id || row.path !== path || row.missing) throw new Error('The selected library sound changed.')
  let point: SourceSyncPoint | null = null
  let key: string | undefined
  if (seconds !== null) {
    if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(row.sample_rate) || row.sample_rate! < 1 ||
        !Number.isFinite(row.duration) || row.duration! <= 0 || seconds > row.duration!)
      throw new Error('Choose a playhead position inside an indexed sound.')
    point = { sample: Math.round(seconds * row.sample_rate!), sampleRate: row.sample_rate! }
    if (!Number.isSafeInteger(point.sample)) throw new Error('Invalid Sync Point position.')
    key = await unchangedSource(db, path)
  }
  const updated = point
    ? db.prepare('UPDATE sounds SET sync_point_sample=? WHERE id=? AND path=? AND file_key=? AND sample_rate=?').run(point.sample, id, path, key!, point.sampleRate)
    : db.prepare('UPDATE sounds SET sync_point_sample=NULL WHERE id=? AND path=?').run(id, path)
  if (updated.changes !== 1)
    throw new Error('The selected library sound changed.')
  invalidateSearchCache(db)
  return point
}

export async function savedSyncPoint(db: DatabaseSync, path: string): Promise<SourceSyncPoint | undefined> {
  const row = getSoundByPath(db, path)
  if (!row?.syncPoint) return undefined
  await unchangedSource(db, row.path)
  const current = getSoundByPath(db, path)
  if (current?.id !== row.id || current.sample_rate !== row.sample_rate ||
      current.syncPoint?.sample !== row.syncPoint.sample) throw new Error('The saved Sync Point changed. Prepare the sound again.')
  return current.syncPoint
}

// Catalog-only batch operation: clearing a point never opens or writes source audio.
export function clearSyncPoints(db: DatabaseSync, selection: { id: number; path: string }[]): void {
  if (!Array.isArray(selection) || !selection.length || selection.length > 2000000 ||
      selection.some(row => !row || !Number.isSafeInteger(row.id) || row.id < 1 ||
        typeof row.path !== 'string' || !row.path || row.path.length > 4096) ||
      new Set(selection.map(row => row.id)).size !== selection.length)
    throw new Error('Select valid library sounds to clear their Sync Points.')
  const update = db.prepare('UPDATE sounds SET sync_point_sample=NULL WHERE id=? AND path=?')
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of selection)
      if (update.run(row.id, row.path).changes !== 1) throw new Error('The selected library sounds changed. Select them again.')
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  invalidateSearchCache(db)
}
