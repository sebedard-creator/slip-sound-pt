import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isConfirmedPlacement, type ProToolsPlacement } from '../shared/proTools'

// A separate connection stays tied to the original catalog while Spot runs.
// Finalization is idempotent and releases the connection on every outcome.
export function beginSpotPopularity(filename: string, soundId: number) {
  if (!existsSync(filename)) throw new Error('The original catalog is unavailable for Popularity.')
  const db = new DatabaseSync(filename)
  try { db.exec('PRAGMA busy_timeout = 3000') }
  catch (error) { db.close(); throw error }
  let finished = false
  return (placement?: ProToolsPlacement): { path: string; popularity: number } | undefined => {
    if (finished) return undefined
    finished = true
    try {
      if (!isConfirmedPlacement(placement)) return undefined
      return db.prepare(`UPDATE sounds SET popularity = popularity + 1
        WHERE id = ? RETURNING path, popularity`).get(soundId) as { path: string; popularity: number } | undefined
    } finally { db.close() }
  }
}
