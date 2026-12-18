import { canSearchLibrary } from './librarySearch'
import { clapTextQuery } from '../../shared/clapText'
import { validateSimilarityRegion } from '../../shared/similarity'
import type { TransferRegion } from '../../shared/proTools'

export const SEARCH_HISTORY_KEY = 'slipsound:search-history'
export const MAX_SEARCH_HISTORY = 50

export interface SimilarityHistoryEntry {
  kind: 'similarity'
  folder: string
  path: string
  filename: string
  region?: TransferRegion
}
export interface ClapTextHistoryEntry { kind: 'clap-text'; folder: string; query: string }
export type SearchHistoryEntry = string | SimilarityHistoryEntry | ClapTextHistoryEntry

function normalizeHistory(value: unknown): SearchHistoryEntry[] {
  if (!Array.isArray(value)) return []
  const result: SearchHistoryEntry[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    let normalized: SearchHistoryEntry, key: string
    if (typeof entry === 'string') {
      if (!canSearchLibrary(entry, true)) continue
      normalized = entry.trim().normalize('NFC')
      key = `query:${normalized.toLowerCase()}`
    } else if (entry?.kind === 'clap-text') {
      if (typeof entry.folder !== 'string' || !entry.folder || entry.folder.length > 4096 || entry.folder.includes('\0')) continue
      let query: string
      try { query = clapTextQuery(entry.query) } catch { continue }
      normalized = { kind: 'clap-text', folder: entry.folder, query }
      key = JSON.stringify(['clap-text', entry.folder, query.toLowerCase()])
    } else {
      if (!entry || entry.kind !== 'similarity' ||
          ![entry.folder, entry.path, entry.filename].every(text => typeof text === 'string' && text.length > 0 && text.length <= 4096 && !text.includes('\0'))) continue
      let region: TransferRegion | undefined
      try { if (entry.region !== undefined) region = validateSimilarityRegion(entry.region) } catch { continue }
      normalized = { kind: 'similarity', folder: entry.folder, path: entry.path, filename: entry.filename, ...(region ? { region } : {}) }
      key = JSON.stringify(['similarity', entry.folder, entry.path, region?.start ?? null, region?.end ?? null])
    }
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
    if (result.length === MAX_SEARCH_HISTORY) break
  }
  return result
}

export function withRecentSearch(history: readonly SearchHistoryEntry[], query: SearchHistoryEntry): SearchHistoryEntry[] {
  return normalizeHistory([query, ...history])
}

export function readSearchHistory(storage: Pick<Storage, 'getItem'> = localStorage): SearchHistoryEntry[] {
  try { return normalizeHistory(JSON.parse(storage.getItem(SEARCH_HISTORY_KEY) ?? '[]')) }
  catch { return [] }
}

export function writeSearchHistory(history: readonly SearchHistoryEntry[], storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(normalizeHistory(history)))
}
