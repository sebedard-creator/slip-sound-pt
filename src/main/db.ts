import { DatabaseSync } from 'node:sqlite'
import { dirname, join, relative } from 'path'
import { type FolderNode, buildFolderTree, folderRange } from '../shared/folders'

import type { MediaMetadata } from '../shared/catalog'
import { searchableMetadata } from './mediaMetadata'

export const DB_FILENAME = 'slip-sound.db'

export interface SoundRow {
  id: number
  path: string
  filename: string
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  favorite: boolean
  category_manual: boolean
  metadata?: MediaMetadata
  missing?: boolean
}

const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS sounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT UNIQUE NOT NULL,
    filename TEXT NOT NULL,
    duration REAL,
    channels INTEGER,
    sample_rate INTEGER,
    filesize INTEGER,
    category TEXT NOT NULL DEFAULT 'Uncategorized',
    subcategory TEXT,
    confidence REAL NOT NULL DEFAULT 0,
    matched_terms TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    category_manual INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_duration ON sounds(duration);
CREATE INDEX IF NOT EXISTS idx_channels ON sounds(channels);
`

// These reference columns that may not exist yet on a pre-v2 database, so
// they're created only after migrateIfNeeded has ensured the columns exist —
// never as part of BASE_SCHEMA, which must stay safe to run against an old table.
const CATEGORY_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_category ON sounds(category);
CREATE INDEX IF NOT EXISTS idx_category_subcategory ON sounds(category, subcategory);
CREATE INDEX IF NOT EXISTS idx_confidence ON sounds(confidence);
`

// Same rationale as CATEGORY_INDEXES: references a column that may not
// exist yet on an older database, so it's applied only after migration.
const FAVORITE_INDEX = `
CREATE INDEX IF NOT EXISTS idx_favorite ON sounds(favorite);
`

const FTS_COLUMNS = ['filename', 'category', 'subcategory', 'folder', 'metadata_text']

// Words split on anything that isn't a letter or digit, so "door" finds
// "0002_Door_Thick.wav" and "door-slam.wav"; accents are ignored.
const FTS_TOKENIZER = 'unicode61 remove_diacritics 2'

// Folder of a file relative to the library root ('' for files at the root),
// indexed so searching "rain" also finds sounds kept in a "Rain" folder.
export function relativeFolder(root: string, filePath: string): string {
  return relative(root, dirname(filePath))
}

function createFtsAndTriggers(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS sounds_fts USING fts5(
        filename,
        category,
        subcategory,
        folder,
        metadata_text,
        content='sounds',
        content_rowid='id',
        tokenize = "${FTS_TOKENIZER}"
    );

    CREATE TRIGGER IF NOT EXISTS sounds_ai AFTER INSERT ON sounds BEGIN
      INSERT INTO sounds_fts(rowid, filename, category, subcategory, folder, metadata_text)
      VALUES (new.id, new.filename, new.category, new.subcategory, new.folder, new.metadata_text);
    END;

    CREATE TRIGGER IF NOT EXISTS sounds_ad AFTER DELETE ON sounds BEGIN
      INSERT INTO sounds_fts(sounds_fts, rowid, filename, category, subcategory, folder, metadata_text)
      VALUES ('delete', old.id, old.filename, old.category, old.subcategory, old.folder, old.metadata_text);
    END;

    CREATE TRIGGER IF NOT EXISTS sounds_au
    AFTER UPDATE OF filename, category, subcategory, folder, metadata_text ON sounds
    WHEN old.filename IS NOT new.filename OR old.category IS NOT new.category
      OR old.subcategory IS NOT new.subcategory OR old.folder IS NOT new.folder
      OR old.metadata_text IS NOT new.metadata_text
    BEGIN
      INSERT INTO sounds_fts(sounds_fts, rowid, filename, category, subcategory, folder, metadata_text)
      VALUES ('delete', old.id, old.filename, old.category, old.subcategory, old.folder, old.metadata_text);
      INSERT INTO sounds_fts(rowid, filename, category, subcategory, folder, metadata_text)
      VALUES (new.id, new.filename, new.category, new.subcategory, new.folder, new.metadata_text);
    END;
  `)
}

// Migrates a pre-v2 database (no category/subcategory/confidence columns,
// FTS indexing filename only) up to the current schema in place.
function migrateIfNeeded(db: DatabaseSync, root: string): void {
  const columns = db.prepare('PRAGMA table_info(sounds)').all() as { name: string }[]
  const columnNames = new Set(columns.map((c) => c.name))

  const missingCategory = !columnNames.has('category')
  if (missingCategory) {
    db.exec("ALTER TABLE sounds ADD COLUMN category TEXT NOT NULL DEFAULT 'Uncategorized';")
  }
  if (!columnNames.has('subcategory')) {
    db.exec('ALTER TABLE sounds ADD COLUMN subcategory TEXT;')
  }
  if (!columnNames.has('confidence')) {
    db.exec('ALTER TABLE sounds ADD COLUMN confidence REAL NOT NULL DEFAULT 0;')
  }
  if (!columnNames.has('matched_terms')) {
    db.exec('ALTER TABLE sounds ADD COLUMN matched_terms TEXT;')
  }
  if (!columnNames.has('favorite')) {
    db.exec('ALTER TABLE sounds ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;')
  }
  if (!columnNames.has('category_manual')) {
    db.exec('ALTER TABLE sounds ADD COLUMN category_manual INTEGER NOT NULL DEFAULT 0;')
  }
  if (!columnNames.has('folder')) {
    db.exec('ALTER TABLE sounds ADD COLUMN folder TEXT;')
  }

  for (const [name, type] of Object.entries({
    metadata_json: 'TEXT', metadata_text: 'TEXT', cat_id: 'TEXT COLLATE NOCASE', project: 'TEXT COLLATE NOCASE',
    scene: 'TEXT COLLATE NOCASE', mtime: 'REAL', file_key: 'TEXT', scan_token: 'TEXT',
    missing: 'INTEGER NOT NULL DEFAULT 0', catalog_version: 'INTEGER NOT NULL DEFAULT 0'
  })) {
    if (!columnNames.has(name)) db.exec(`ALTER TABLE sounds ADD COLUMN ${name} ${type}`)
  }

  db.exec(`CREATE INDEX IF NOT EXISTS idx_filename ON sounds(filename COLLATE NOCASE, id);
    CREATE INDEX IF NOT EXISTS idx_cat_id ON sounds(cat_id);
    CREATE INDEX IF NOT EXISTS idx_folder ON sounds(folder);
    CREATE INDEX IF NOT EXISTS idx_project ON sounds(project);
    CREATE INDEX IF NOT EXISTS idx_scene ON sounds(scene);
    CREATE INDEX IF NOT EXISTS idx_sample_rate ON sounds(sample_rate);`)
  db.exec(CATEGORY_INDEXES)
  db.exec(FAVORITE_INDEX)

  // Check whether the existing FTS table already has the category/subcategory
  // columns; if not (old schema, or didn't exist yet), rebuild it.
  const ftsInfo = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'sounds_fts'").get() as
    | { sql: string }
    | undefined
  const ftsNeedsRebuild =
    !ftsInfo ||
    !FTS_COLUMNS.every((col) => ftsInfo.sql.includes(col)) ||
    !ftsInfo.sql.includes(FTS_TOKENIZER)

  if (ftsNeedsRebuild) {
    // Old triggers don't know the folder column; drop them before backfilling it.
    db.exec('DROP TRIGGER IF EXISTS sounds_ai;')
    db.exec('DROP TRIGGER IF EXISTS sounds_ad;')
    db.exec('DROP TRIGGER IF EXISTS sounds_au;')
    backfillFolders(db, root)
    db.exec('DROP TABLE IF EXISTS sounds_fts;')
    createFtsAndTriggers(db)
    db.exec("INSERT INTO sounds_fts(sounds_fts) VALUES ('rebuild');")
  }
}

function backfillFolders(db: DatabaseSync, root: string): void {
  const rows = db.prepare('SELECT id, path FROM sounds WHERE folder IS NULL').all() as {
    id: number
    path: string
  }[]
  if (rows.length === 0) return
  const update = db.prepare('UPDATE sounds SET folder = ? WHERE id = ?')
  for (const r of rows) update.run(relativeFolder(root, r.path), r.id)
}

export function dbPathForFolder(folder: string): string {
  return join(folder, DB_FILENAME)
}

export function openDatabase(folder: string, filename = dbPathForFolder(folder)): DatabaseSync {
  const db = new DatabaseSync(filename)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; BEGIN;')
    db.exec(BASE_SCHEMA)
    migrateIfNeeded(db, folder)
    createFtsAndTriggers(db)
    db.exec('COMMIT')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export interface InsertableSound {
  path: string
  filename: string
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  folder: string
  metadata?: MediaMetadata
  mtime?: number
  fileKey?: string
  scanToken?: string
  catalogVersion?: number
}

export function insertSounds(db: DatabaseSync, rows: InsertableSound[]): void {
  // favorite is deliberately absent from the UPDATE SET clause: on a re-index
  // an existing row is upserted (metadata refreshed) but its favorite flag —
  // and any other future per-file user state — survives untouched. Only a
  // brand new row gets the column default (0). category/subcategory/
  // confidence/matched_terms follow the same rule, but conditionally: if the
  // user manually assigned a category (category_manual=1), the classifier's
  // fresh guess on this reindex is discarded so their choice sticks.
  const stmt = db.prepare(
    `INSERT INTO sounds (path, filename, duration, channels, sample_rate, filesize, category, subcategory, confidence, matched_terms, folder,
       metadata_json, metadata_text, cat_id, project, scene, mtime, file_key, scan_token, catalog_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       filename = excluded.filename,
       folder = excluded.folder,
       duration = excluded.duration,
       channels = excluded.channels,
       sample_rate = excluded.sample_rate,
       filesize = excluded.filesize,
       metadata_json = excluded.metadata_json, metadata_text = excluded.metadata_text,
       cat_id = excluded.cat_id, project = excluded.project, scene = excluded.scene,
       mtime = excluded.mtime, file_key = excluded.file_key,
       scan_token = excluded.scan_token, catalog_version = excluded.catalog_version, missing = 0,
       category = CASE WHEN sounds.category_manual = 1 THEN sounds.category ELSE excluded.category END,
       subcategory = CASE WHEN sounds.category_manual = 1 THEN sounds.subcategory ELSE excluded.subcategory END,
       confidence = CASE WHEN sounds.category_manual = 1 THEN sounds.confidence ELSE excluded.confidence END,
       matched_terms = CASE WHEN sounds.category_manual = 1 THEN sounds.matched_terms ELSE excluded.matched_terms END`
  )
  db.exec('BEGIN')
  try {
    for (const row of rows) {
      stmt.run(
        row.path,
        row.filename,
        row.duration,
        row.channels,
        row.sample_rate,
        row.filesize,
        row.category,
        row.subcategory,
        row.confidence,
        JSON.stringify(row.matched_terms),
        row.folder,
        row.metadata ? JSON.stringify(row.metadata) : null,
        searchableMetadata(row.metadata) || null,
        row.metadata?.ucs?.catId ?? null,
        row.metadata?.ixml?.project || null,
        row.metadata?.ixml?.scene || null,
        row.mtime ?? null,
        row.fileKey ?? null,
        row.scanToken ?? null,
        row.catalogVersion ?? 0
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export type SortColumn = 'favorite' | 'filename' | 'category' | 'duration' | 'channels' | 'sample_rate' | 'filesize'
export type SortDir = 'asc' | 'desc'

export interface SearchParams {
  query: string
  maxDuration?: number
  channels?: number
  category?: string
  subcategory?: string
  // Only sounds inside this folder (absolute path), including its subfolders.
  folder?: string
  minConfidence?: number
  favoriteOnly?: boolean
  catId?: string
  project?: string
  scene?: string
  sampleRate?: number
  availableOnly?: boolean
  sortBy?: SortColumn
  sortDir?: SortDir
  limit?: number
  offset?: number
}

// Whitelisted so sortBy can never be interpolated into raw SQL unchecked.
const SORT_COLUMN_SQL: Record<SortColumn, string> = {
  favorite: 's.favorite',
  filename: 's.filename COLLATE NOCASE',
  category: 's.category COLLATE NOCASE',
  duration: 's.duration',
  channels: 's.channels',
  sample_rate: 's.sample_rate',
  filesize: 's.filesize'
}

function buildOrderByClause(sortBy: SortColumn | undefined, sortDir: SortDir | undefined): string {
  if (!sortBy) return ''
  const col = SORT_COLUMN_SQL[sortBy]
  if (!col) return ''
  const dir = sortDir === 'desc' ? 'DESC' : 'ASC'
  if (sortBy === 'filename') return ` ORDER BY ${col} ${dir}, s.id ${dir}`
  // NULLs always sort last regardless of direction — an unset duration/size
  // shouldn't jump to the top just because you sorted descending.
  return ` ORDER BY ${col} IS NULL, ${col} ${dir}, s.filename COLLATE NOCASE ASC, s.id ASC`
}

interface SoundRowRaw {
  id: number
  path: string
  filename: string
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string | null
  favorite: number
  category_manual: number
  metadata_json?: string | null
  missing?: number
}

function parseRow({ metadata_json, ...row }: SoundRowRaw): SoundRow {
  let matchedTerms: string[] = []
  if (row.matched_terms) {
    try {
      matchedTerms = JSON.parse(row.matched_terms)
    } catch {
      matchedTerms = []
    }
  }
  return {
    ...row,
    matched_terms: matchedTerms,
    favorite: row.favorite === 1,
    category_manual: row.category_manual === 1,
    metadata: metadata_json ? JSON.parse(metadata_json) as MediaMetadata : undefined,
    missing: row.missing === 1
  }
}

export function getSoundByPath(db: DatabaseSync, path: string): SoundRow | null {
  const row = db
    .prepare(
      `SELECT id, filename, path, duration, channels, sample_rate, filesize,
              category, subcategory, confidence, matched_terms, favorite, category_manual, metadata_json, missing
       FROM sounds WHERE path = ?`
    )
    .get(path) as SoundRowRaw | undefined
  return row ? parseRow(row) : null
}

export function setFavorite(db: DatabaseSync, path: string, favorite: boolean): void {
  db.prepare('UPDATE sounds SET favorite = ? WHERE path = ?').run(favorite ? 1 : 0, path)
}

export function toggleFavorite(db: DatabaseSync, path: string): boolean {
  const row = db.prepare('SELECT favorite FROM sounds WHERE path = ?').get(path) as
    | { favorite: number }
    | undefined
  const next = !row?.favorite
  setFavorite(db, path, next)
  return next
}

// Manually assigns a category/subcategory to a sound, marking it so a future
// reindex's auto-classification pass won't overwrite the choice.
export function setCategory(db: DatabaseSync, path: string, category: string, subcategory: string | null): void {
  db.prepare(
    `UPDATE sounds
     SET category = ?, subcategory = ?, confidence = 1, category_manual = 1
     WHERE path = ?`
  ).run(category, subcategory, path)
}

export function setCategories(db: DatabaseSync, paths: string[], category: string, subcategory: string | null): void {
  const stmt = db.prepare(
    `UPDATE sounds
     SET category = ?, subcategory = ?, confidence = 1, category_manual = 1
     WHERE path = ?`
  )
  db.exec('BEGIN')
  try {
    for (const path of paths) stmt.run(category, subcategory, path)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Reverts a sound to "Uncategorized" and clears the manual flag, so the next
// reindex is free to auto-classify it again from its filename.
export function clearCategory(db: DatabaseSync, path: string): void {
  db.prepare(
    `UPDATE sounds
     SET category = 'Uncategorized', subcategory = NULL, confidence = 0, matched_terms = NULL, category_manual = 0
     WHERE path = ?`
  ).run(path)
}

export function clearCategories(db: DatabaseSync, paths: string[]): void {
  const stmt = db.prepare(
    `UPDATE sounds
     SET category = 'Uncategorized', subcategory = NULL, confidence = 0, matched_terms = NULL, category_manual = 0
     WHERE path = ?`
  )
  db.exec('BEGIN')
  try {
    for (const path of paths) stmt.run(path)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function matchingSource(params: SearchParams): { sql: string; args: (string | number)[] } {
  const clauses: string[] = []
  const args: (string | number)[] = []
  const match = ftsQuery(params.query)
  if (match) {
    clauses.push('sounds_fts MATCH ?')
    args.push(match)
  }
  const exact = [
    ['channels', params.channels], ['category', params.category], ['subcategory', params.subcategory],
    ['cat_id', params.catId], ['project', params.project], ['scene', params.scene], ['sample_rate', params.sampleRate]
  ] as const
  for (const [column, value] of exact) {
    if (value === undefined) continue
    clauses.push(`s.${column} = ?`)
    args.push(value)
  }
  if (params.folder) {
    clauses.push('s.path >= ? AND s.path < ?')
    args.push(...folderRange(params.folder))
  }
  if (params.maxDuration !== undefined) {
    clauses.push('s.duration < ?')
    args.push(params.maxDuration)
  }
  if (params.minConfidence !== undefined) {
    clauses.push('s.confidence >= ?')
    args.push(params.minConfidence)
  }
  if (params.favoriteOnly) clauses.push('s.favorite = 1')
  if (params.availableOnly) clauses.push('s.missing = 0')
  // Keep FTS as the outer loop. A selective-looking category index can otherwise
  // trigger an FTS prefix lookup for every candidate row.
  const source = match ? 'sounds_fts CROSS JOIN sounds s ON s.id = sounds_fts.rowid' : 'sounds s'
  return { sql: source + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''), args }
}

export function searchSounds(db: DatabaseSync, params: SearchParams): SoundRow[] {
  const { sql, args } = matchingSource(params)
  const order = buildOrderByClause(params.sortBy, params.sortDir)
  const rows = db.prepare(`SELECT s.id, s.path, s.filename, s.duration, s.channels, s.sample_rate,
    s.filesize, s.category, s.subcategory, s.confidence, s.matched_terms, s.favorite, s.category_manual,
    s.metadata_json, s.missing FROM ${sql}${order} LIMIT ? OFFSET ?`)
    .all(...args, params.limit ?? 50, params.offset ?? 0) as unknown as SoundRowRaw[]
  return rows.map(parseRow)
}

export function countMatchingSounds(db: DatabaseSync, params: SearchParams): number {
  const { sql, args } = matchingSource(params)
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${sql}`).get(...args) as { count: number }).count
}

// Every word must match the start of a word in the name, category or folder, in
// any order: "door squeak" finds "Squeaky_Door_02.wav". Null when there's nothing
// searchable, e.g. only punctuation.
export function ftsQuery(raw: string | undefined): string | null {
  const words = (raw ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  return words.length ? words.map((w) => `"${w}"*`).join(' ') : null
}

export function countSounds(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) as c FROM sounds').get() as { c: number }
  return row.c
}

export interface CategoryFacet {
  category: string
  subcategory: string | null
  count: number
}

export function getCategoryFacets(db: DatabaseSync): CategoryFacet[] {
  const rows = db
    .prepare(
      `SELECT category, subcategory, COUNT(*) as count
       FROM sounds
       GROUP BY category, subcategory
       ORDER BY count DESC`
    )
    .all() as { category: string; subcategory: string | null; count: number }[]
  return rows
}

// Folder hierarchy under `root`, with recursive sound counts.
export function getFolderTree(db: DatabaseSync, root: string): FolderNode {
  const rows = db.prepare('SELECT folder, COUNT(*) AS count FROM sounds GROUP BY folder').all() as unknown as { folder: string | null; count: number }[]
  return buildFolderTree(rows.map(({ folder, count }) => ({ path: join(root, folder ?? '', '_'), count })), root)
}

// User-editable state of a sound, captured before and after an edit for undo/redo.
export interface SoundState {
  path: string
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  category_manual: boolean
  favorite: boolean
}

export function getSoundStates(db: DatabaseSync, paths: string[]): SoundState[] {
  const stmt = db.prepare(
    `SELECT path, category, subcategory, confidence, matched_terms, category_manual, favorite
     FROM sounds WHERE path = ?`
  )
  const out: SoundState[] = []
  for (const p of paths) {
    const r = stmt.get(p) as
      | {
          path: string
          category: string
          subcategory: string | null
          confidence: number
          matched_terms: string | null
          category_manual: number
          favorite: number
        }
      | undefined
    if (!r) continue
    out.push({
      path: r.path,
      category: r.category,
      subcategory: r.subcategory,
      confidence: r.confidence,
      matched_terms: r.matched_terms ? JSON.parse(r.matched_terms) : [],
      category_manual: r.category_manual === 1,
      favorite: r.favorite === 1
    })
  }
  return out
}

export function restoreSoundStates(db: DatabaseSync, states: SoundState[]): void {
  const stmt = db.prepare(
    `UPDATE sounds SET category = ?, subcategory = ?, confidence = ?, matched_terms = ?,
       category_manual = ?, favorite = ? WHERE path = ?`
  )
  db.exec('BEGIN')
  try {
    for (const s of states) {
      stmt.run(
        s.category,
        s.subcategory,
        s.confidence,
        JSON.stringify(s.matched_terms),
        s.category_manual ? 1 : 0,
        s.favorite ? 1 : 0,
        s.path
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
