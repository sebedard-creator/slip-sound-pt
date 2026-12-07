import type { DatabaseSync } from 'node:sqlite'
import type { CatalogScanProgress } from '../shared/catalogScan'

const ELIGIBLE_SOUNDS = 'coalesce(s.missing,0)=0 AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path=s.path)'

export function countCatalogScanSounds(catalog: DatabaseSync): number {
  return (catalog.prepare(`SELECT count(*) AS total FROM sounds s WHERE ${ELIGIBLE_SOUNDS}`).get() as { total: number }).total
}

// Append new eligible IDs without revisiting the durable prefix. Counters describe
// this pass, while the current library size is reported separately.
export function extendCatalogScan(catalog: DatabaseSync, scan: CatalogScanProgress): CatalogScanProgress {
  const pending = catalog.prepare(`SELECT coalesce(max(s.id),0) AS upperId,count(*) AS remaining
    FROM sounds s WHERE s.id>? AND ${ELIGIBLE_SOUNDS}`).get(scan.cursor) as { upperId: number; remaining: number }
  const upperId = Math.max(scan.upperId, pending.upperId), total = scan.done + pending.remaining
  const complete = scan.complete && pending.remaining === 0
  return upperId === scan.upperId && total === scan.total && complete === scan.complete
    ? scan : { ...scan, upperId, total, complete }
}

export function readCatalogScan(db: DatabaseSync, key = 'full-scan'): CatalogScanProgress | undefined {
  const saved = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined
  if (!saved) return undefined
  try {
    const scan = JSON.parse(saved.value) as CatalogScanProgress
    if (!scan || typeof scan !== 'object' || typeof scan.complete !== 'boolean' ||
      (['cursor', 'upperId', 'done', 'total', 'reused', 'failed'] as const).some(name => !Number.isSafeInteger(scan[name]) || scan[name] < 0) ||
      scan.cursor > scan.upperId || scan.done > scan.total || scan.reused + scan.failed > scan.done ||
      (scan.lastError !== undefined && typeof scan.lastError !== 'string'))
      throw new Error('Invalid scan position.')
    return scan
  } catch { throw new Error('Saved library scan progress is invalid; existing cached data has been retained.') }
}

export function saveCatalogScan(db: DatabaseSync, scan: CatalogScanProgress, key = 'full-scan'): void {
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key, JSON.stringify(scan))
}

export function beginCatalogScan(index: DatabaseSync, catalog: DatabaseSync, key = 'full-scan'): CatalogScanProgress {
  const previous = readCatalogScan(index, key)
  if (previous && !previous.complete) return previous
  const scope = catalog.prepare(`SELECT coalesce(max(s.id),0) AS upperId,count(*) AS total FROM sounds s
    WHERE ${ELIGIBLE_SOUNDS}`)
    .get() as { upperId: number; total: number }
  const scan: CatalogScanProgress = { ...scope, cursor: 0, done: 0, reused: 0, failed: 0, complete: false }
  saveCatalogScan(index, scan, key)
  return scan
}

// Keyset pages bound memory and resume directly at the durable cursor, without revisiting the prefix on disk.
export function catalogScanPage(catalog: DatabaseSync, scan: CatalogScanProgress): number[] {
  return (catalog.prepare(`SELECT s.id FROM sounds s WHERE s.id>? AND s.id<=? AND ${ELIGIBLE_SOUNDS} ORDER BY s.id LIMIT 128`)
    .all(scan.cursor, scan.upperId) as { id: number }[]).map(row => row.id)
}

export function advanceCatalogScan(index: DatabaseSync, scan: CatalogScanProgress, id: number,
  reused: boolean, error?: string, key = 'full-scan'): CatalogScanProgress {
  if (!Number.isSafeInteger(id) || id <= scan.cursor || id > scan.upperId || scan.complete)
    throw new Error('Invalid library scan checkpoint.')
  const next = { ...scan, cursor: id, done: scan.done + 1, total: Math.max(scan.total, scan.done + 1), reused: scan.reused + Number(reused),
    failed: scan.failed + Number(!!error), ...(error ? { lastError: error } : {}) }
  // Cached work is committed before its cursor. A crash between the two merely reuses that one file on resume.
  saveCatalogScan(index, next, key)
  return next
}
