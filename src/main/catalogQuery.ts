import { DatabaseSync } from 'node:sqlite'
import { parentPort } from 'node:worker_threads'
import { countMatchingSounds, getCategoryFacets, getFolderTree, searchSounds, type SearchParams } from './db'

export type CatalogQuery =
  | { kind: 'page' | 'count'; params: SearchParams }
  | { kind: 'facets' }
  | { kind: 'folders'; root: string }

parentPort?.on('message', ({ id, filename, query }: { id: number; filename: string; query: CatalogQuery }) => {
  try {
    const db = new DatabaseSync(filename, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 3000')
      let value
      switch (query.kind) {
        case 'page': value = searchSounds(db, query.params); break
        case 'count': value = countMatchingSounds(db, query.params); break
        case 'facets': value = getCategoryFacets(db); break
        case 'folders': value = getFolderTree(db, query.root); break
      }
      parentPort!.postMessage({ id, value })
    } finally {
      db.close()
    }
  } catch (error) {
    parentPort!.postMessage({ id, error: String(error) })
  }
})
