import { randomUUID } from 'node:crypto'
import { constants, mkdirSync, readdirSync } from 'node:fs'
import { access, lstat, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { CatalogEntry, CatalogView } from '../shared/catalog'
import { countSounds, openDatabase } from './db'
import { sameSourceIdentity, sourceIdentity } from './indexer'
import { readCatalog } from './catalogReaders'

interface Source {
  folder: string
  identity: string
  openedAt: number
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
  const db = openDatabase(folder, filename)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS catalog_source(
      id INTEGER PRIMARY KEY CHECK(id = 1), folder TEXT NOT NULL, identity TEXT NOT NULL, opened_at INTEGER NOT NULL
    )`)
    const openedAt = Date.now()
    db.prepare(
      `INSERT INTO catalog_source VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET opened_at = excluded.opened_at`
    ).run(folder, identity, openedAt)
    return { db, filename, source: { folder, identity, openedAt } }
  } catch (error) {
    db.close()
    throw error
  }
}

const probes = new WeakMap<Source, Promise<boolean>>()

export async function catalogOnline(source: Source): Promise<boolean> {
  let probe = probes.get(source)
  if (!probe) {
    probe = access(source.folder, constants.R_OK | constants.X_OK)
      .then(() => sourceIdentity(source.folder))
      .then(
        (identity) => sameSourceIdentity(identity.key, source.identity),
        () => false
      )
      .finally(() => probes.delete(source))
    probes.set(source, probe)
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      probe,
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), 2000)
      })
    ])
  } finally {
    clearTimeout(timeout)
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

// Call only after confirmation and after all application connections to this catalog are closed.
// Only registry-owned UUID SQLite files are eligible; the media folder is never a deletion target.
export async function deleteCatalog(storage: string, folder: string): Promise<void> {
  const entry = entries(storage).find((item) => item.folder === folder)
  if (!entry) throw new Error('Local library not found')
  const storagePath = await realpath(storage)
  const filename = basename(entry.filename)
  const path = resolve(storagePath, filename)
  if (!/^[0-9a-f-]{36}\.sqlite$/.test(filename) || dirname(path) !== storagePath)
    throw new Error('Invalid catalog location')
  const owned = [path, path + '-wal', path + '-shm']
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
): Promise<void> {
  const folder = await realpath(input)
  const identity = (await sourceIdentity(folder)).key
  if (
    entries(storage).some((entry) => entry.folder === folder && entry.filename !== catalog.filename)
  ) {
    throw new Error('This folder already has a different local catalog')
  }
  const { db, source } = catalog
  const prefix = (root: string): string => (root.endsWith(sep) ? root : root + sep)
  db.exec('BEGIN')
  try {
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
    db.exec('UPDATE sounds SET missing = 1 WHERE missing = 0')
    db.prepare('UPDATE catalog_source SET folder = ?, identity = ?').run(folder, identity)
    db.exec('COMMIT')
    catalog.source = { ...source, folder, identity }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
