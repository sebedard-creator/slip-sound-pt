import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { lstat, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { CatalogEntry, CatalogView } from '../shared/catalog'
import { countSounds, openDatabase } from './db'
import { catalogOnline, identityDifferences, invalidateLibraryUpdate, sameSourceIdentity, sourceIdentity } from './indexer'
import { removeSimilarityIndex } from './similarityCache'
export { catalogOnline } from './indexer'
import { mountedVolume } from './catalogVolume'
import { readCatalog } from './catalogReaders'

interface Source {
  folder: string
  identity: string
  openedAt: number
  cacheIdentity?: string
}

interface Entry extends Source {
  filename: string
}

export interface OpenCatalog {
  db: DatabaseSync
  filename: string
  source: Source
}

function entries(storage: string): Entry[] {
  mkdirSync(storage, { recursive: true })
  const found: Entry[] = []
  for (const item of readdirSync(storage, { withFileTypes: true })) {
    if (!item.isFile() || !/^[0-9a-f-]{36}\.sqlite$/.test(item.name)) continue
    const filename = join(storage, item.name)
    try {
      const db = new DatabaseSync(filename, { readOnly: true })
      try {
        const source = db
          .prepare('SELECT folder, identity, opened_at AS openedAt FROM catalog_source')
          .get() as unknown as Source | undefined
        if (source) found.push({ ...source, filename })
      } finally {
        db.close()
      }
    } catch (error) {
      console.warn('Could not list local catalog', filename, error)
    }
  }
  return found.sort((a, b) => b.openedAt - a.openedAt)
}

export function listCatalogs(storage: string): CatalogEntry[] {
  return entries(storage)
    .filter((entry) => entry.openedAt > 0)
    .map(({ folder, openedAt }) => ({ folder, openedAt }))
}

// Keep the original cache namespace across trusted changes of the mount's device number.
function bindVolume(
  db: DatabaseSync, folder: string, identity: string,
  volume: Awaited<ReturnType<typeof mountedVolume>>
): { identity: string; cacheIdentity?: string } {
  db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
  const get = db.prepare('SELECT value FROM settings WHERE key=?')
  const uuid = get.get('volume-uuid')?.value
  const cacheIdentity = String(get.get('volume-cache-identity')?.value ?? identity)
  if (!volume) return { identity, cacheIdentity }
  const exact = sameSourceIdentity(identity, volume.identity)
  if (!exact || (uuid && uuid !== volume.uuid)) {
    // Retain only the last comparison locally, without paths or disk serial numbers.
    const changed = identityDifferences(identity, volume.identity)
    if (uuid && uuid !== volume.uuid) changed.push('volume UUID')
    const diagnostic = { at: Date.now(), changed, uuidMatched: uuid ? uuid === volume.uuid : null }
    console.info('Library identity check', diagnostic)
    db.prepare("INSERT OR REPLACE INTO settings VALUES('last-volume-change', ?)").run(JSON.stringify(diagnostic))
  }
  if (uuid && uuid !== volume.uuid) {
    if (exact) throw new Error('A different volume is mounted at the library path. Connect the original disk.')
    return { identity, cacheIdentity }
  }
  if (exact) {
    // Bootstrap old catalogs only after the original strict check succeeds.
    if (!uuid) db.prepare("INSERT INTO settings VALUES('volume-uuid', ?)").run(volume.uuid)
    return { identity, cacheIdentity }
  }
  const device = volume.identity.split(':')[0]
  if (!uuid || !sameSourceIdentity(identity.replace(/^\d+:/, device + ':'), volume.identity))
    return { identity, cacheIdentity }

  db.prepare("INSERT OR IGNORE INTO settings VALUES('volume-cache-identity', ?)").run(cacheIdentity)
  // Preserve a paused discovery queue. Never rewrite a checkpoint for a different source.
  const checkpoint = get.get('library-update')?.value
  if (typeof checkpoint === 'string') {
    let saved
    try { saved = JSON.parse(checkpoint) } catch { /* Leave invalid progress for the update reader. */ }
    if (saved?.root === folder && typeof saved.identity === 'string' && sameSourceIdentity(saved.identity, identity)) {
      db.prepare("UPDATE settings SET value=? WHERE key='library-update'")
        .run(JSON.stringify({ ...saved, identity: volume.identity }))
    }
  }
  return { identity: volume.identity, cacheIdentity }
}

export async function activateCatalog(storage: string, input: string): Promise<OpenCatalog> {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Choose a media folder')
  let folder = resolve(input)
  const catalogs = entries(storage)
  let existing = catalogs.find((entry) => entry.folder === folder)
  if (!existing) {
    folder = await realpath(folder)
    existing = catalogs.find((entry) => entry.folder === folder)
  }
  const identity = existing?.identity ?? (await sourceIdentity(folder)).key
  const filename = existing?.filename ?? join(storage, randomUUID() + '.sqlite')
  // A large schema/index upgrade must not block Electron's main thread.
  await readCatalog(filename, { kind: 'prepare', folder })
  const volume = await mountedVolume(folder)
  const db = openDatabase(folder, filename)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS catalog_source(
      id INTEGER PRIMARY KEY CHECK(id = 1), folder TEXT NOT NULL, identity TEXT NOT NULL, opened_at INTEGER NOT NULL
    )`)
    db.exec('BEGIN IMMEDIATE')
    const bound = bindVolume(db, folder, identity, volume)
    const openedAt = Date.now()
    db.prepare(
      `INSERT INTO catalog_source VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET opened_at = excluded.opened_at, identity = excluded.identity`
    ).run(folder, bound.identity, openedAt)
    db.exec('COMMIT')
    return { db, filename, source: { folder, ...bound, openedAt } }
  } catch (error) {
    db.close()
    throw error
  }
}

export async function catalogView(catalog: OpenCatalog): Promise<CatalogView> {
  const source = catalog.source
  const online = await catalogOnline(source)
  return { folder: source.folder, count: countSounds(catalog.db), online }
}

export function hideCatalog(storage: string, folder: string): void {
  const entry = entries(storage).find((item) => item.folder === folder)
  if (!entry) return
  const db = new DatabaseSync(entry.filename)
  try {
    db.prepare('UPDATE catalog_source SET opened_at = 0').run()
  } finally {
    db.close()
  }
}

// Call only after confirmation and after the catalog connections and analysis worker are closed.
// Deletion is scoped to the registered catalog UUID and its application-owned artifacts.
export async function deleteCatalog(storage: string, folder: string, similarityRoot: string): Promise<void> {
  const entry = entries(storage).find((item) => item.folder === folder)
  if (!entry) throw new Error('Local library not found')
  const storagePath = await realpath(storage)
  const filename = basename(entry.filename)
  const path = resolve(storagePath, filename)
  if (!/^[0-9a-f-]{36}\.sqlite$/.test(filename) || dirname(path) !== storagePath)
    throw new Error('Invalid catalog location')
  const owned = [path, path + '-wal', path + '-shm', path + '.duplicates', path + '.duplicates-wal', path + '.duplicates-shm', path + '.duplicates-journal']
  for (const file of owned) {
    const info = await lstat(file).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && file !== path) return null
      throw error
    })
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error('Invalid catalog file')
  }
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout = 3000')
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    if (checkpoint?.busy) throw new Error('The catalog is still in use')
  } finally {
    db.close()
  }
  // Keep the registered catalog available for a retry if local analysis cleanup fails.
  await removeSimilarityIndex(similarityRoot, filename)
  await unlink(path)
  for (const file of owned.slice(1)) {
    await unlink(file).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
  }
}

export async function reconnectCatalog(
  storage: string,
  catalog: OpenCatalog,
  input: string
): Promise<'recognized' | 'scan'> {
  const folder = await realpath(input)
  const identity = (await sourceIdentity(folder)).key
  if (
    entries(storage).some((entry) => entry.folder === folder && entry.filename !== catalog.filename)
  ) {
    throw new Error('This folder already has a different local catalog')
  }
  const { db, source } = catalog
  const volume = await mountedVolume(folder)
  if (volume && volume.identity !== identity) throw new Error('Library changed during reconnection.')
  const prefix = (root: string): string => (root.endsWith(sep) ? root : root + sep)
  db.exec('BEGIN')
  try {
    if (folder === source.folder) {
      const bound = bindVolume(db, folder, source.identity, volume)
      if (sameSourceIdentity(bound.identity, identity)) {
        db.prepare('UPDATE catalog_source SET identity = ?').run(bound.identity)
        db.exec('COMMIT')
        catalog.source = { ...source, ...bound }
        return 'recognized'
      }
    }
    if (folder !== source.folder) {
      const temporary = randomUUID() + ':'
      const oldPrefix = prefix(source.folder)
      db.prepare('UPDATE sounds SET path = ? || substr(path, length(?) + 1)').run(
        temporary,
        oldPrefix
      )
      db.prepare('UPDATE sounds SET path = ? || substr(path, length(?) + 1)').run(
        prefix(folder),
        temporary
      )
    }
    if (folder !== source.folder) {
      for (const [table, column] of [
        ['sound_groups', 'primary_path'],
        ['sound_members', 'path'],
        ['sound_members', 'primary_path']
      ]) {
        const oldPrefix = prefix(source.folder)
        db.prepare(`UPDATE ${table} SET ${column} = ? || substr(${column}, length(?) + 1)`).run(
          prefix(folder),
          oldPrefix
        )
      }
    }
    // Reconnection invalidates the old discovery queue, even if the new disk has the same mount path.
    invalidateLibraryUpdate(db)
    db.exec("DELETE FROM settings WHERE key IN ('volume-uuid','volume-cache-identity')")
    if (volume) db.prepare("INSERT INTO settings VALUES('volume-uuid', ?)").run(volume.uuid)
    db.exec('UPDATE sounds SET missing = 1 WHERE missing = 0')
    db.prepare('UPDATE catalog_source SET folder = ?, identity = ?').run(folder, identity)
    db.exec('COMMIT')
    catalog.source = { folder, identity, openedAt: source.openedAt }
    return 'scan'
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
