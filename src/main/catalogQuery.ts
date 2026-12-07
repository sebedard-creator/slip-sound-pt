import { DatabaseSync } from 'node:sqlite'
import { parentPort } from 'node:worker_threads'
import { catalogCounts, countMatchingSounds, getCategoryFacets, invalidateSearchCache, openDatabase, searchTablePage, searchSelectionPage, type SearchParams } from './db'

export type CatalogQuery =
  | { kind: 'page' | 'count'; params: SearchParams }
  | { kind: 'facets' | 'totals' }
  | { kind: 'selection'; params: SearchParams; afterId: number }
  | { kind: 'prepare'; folder: string }

let current: { filename: string; db: DatabaseSync } | undefined
let version = ''
const summaries = new Map<string, unknown>()
function connection(filename: string): DatabaseSync {
  if (current?.filename !== filename) {
    current?.db.close()
    const db = new DatabaseSync(filename, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA cache_size = -16384; PRAGMA temp_store = MEMORY')
    current = { filename, db }
    summaries.clear(); version = ''
  }
  return current!.db
}

parentPort?.on('message', ({ id, filename, query }: { id: number; filename: string; query: CatalogQuery }) => {
  let db: DatabaseSync | undefined
  let transaction = false
  try {
    if (query.kind === 'prepare') {
      current?.db.close(); current = undefined
      summaries.clear(); version = ''
      const writer = openDatabase(query.folder, filename)
      writer.close()
      parentPort!.postMessage({ id, value: true })
      return
    }
    db = connection(filename)
    db.exec('BEGIN'); transaction = true
    const nextVersion = JSON.stringify(db.prepare('PRAGMA data_version').get())
    if (nextVersion !== version) { summaries.clear(); version = nextVersion }
    const cacheKey = query.kind === 'count' || query.kind === 'facets' || query.kind === 'totals' ? JSON.stringify(query) : undefined
    let value = cacheKey ? summaries.get(cacheKey) : undefined
    if (value === undefined) {
      switch (query.kind) {
        case 'page': value = searchTablePage(db, query.params); break
        case 'selection': value = searchSelectionPage(db, query.params, query.afterId); break
        case 'count': value = countMatchingSounds(db, query.params); break
        case 'facets': value = getCategoryFacets(db); break
        case 'totals': value = catalogCounts(db); break
      }
      if (cacheKey) {
        if (summaries.size >= 64) summaries.delete(summaries.keys().next().value!)
        summaries.set(cacheKey, value)
      }
    }
    db.exec('COMMIT'); transaction = false
    parentPort!.postMessage({ id, value })
  } catch (error) {
    if (transaction && db) {
      try { db.exec('ROLLBACK') } catch { /* Preserve the original query error. */ }
      invalidateSearchCache(db)
      summaries.clear()
    }
    parentPort!.postMessage({ id, error: String(error) })
  }
})
