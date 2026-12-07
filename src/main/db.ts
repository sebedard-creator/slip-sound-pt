import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative } from 'path'
import { folderRange } from '../shared/folders'
import { ftsQuery } from '../shared/searchQuery'
export { ftsQuery } from '../shared/searchQuery'

import type { CatalogCounts, CatalogSoundRow, MediaMetadata } from '../shared/catalog'
import { CATALOG_METADATA_VERSION, EMBEDDED_CATEGORY_VERSION, searchableMetadata } from './mediaMetadata'
import type { SplitAudioSource } from './audioSource'

export const DB_FILENAME = 'slip-sound.db'

export interface SoundRow extends CatalogSoundRow {
  metadata?: MediaMetadata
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
    popularity INTEGER NOT NULL DEFAULT 0 CHECK (popularity >= 0),
    category TEXT NOT NULL DEFAULT 'Uncategorized',
    subcategory TEXT,
    confidence REAL NOT NULL DEFAULT 0,
    matched_terms TEXT,
    category_manual INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_duration ON sounds(duration);
CREATE INDEX IF NOT EXISTS idx_channels ON sounds(channels);
CREATE TABLE IF NOT EXISTS sound_groups(primary_path TEXT PRIMARY KEY, original_filename TEXT NOT NULL, original_filesize INTEGER NOT NULL, version TEXT NOT NULL, original_channels INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sound_members(path TEXT PRIMARY KEY, primary_path TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_member_primary ON sound_members(primary_path);
`

// These reference columns that may not exist yet on a pre-v2 database, so
// they're created only after migrateIfNeeded has ensured the columns exist —
// never as part of BASE_SCHEMA, which must stay safe to run against an old table.
const CATEGORY_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_category ON sounds(category);
CREATE INDEX IF NOT EXISTS idx_category_subcategory ON sounds(category, subcategory);
CREATE INDEX IF NOT EXISTS idx_confidence ON sounds(confidence);
`

const FTS_COLUMNS = ['filename', 'category', 'subcategory', 'folder', 'metadata_text']

// Words split on anything that isn't a letter or digit, so "door" finds
// "0002_Door_Thick.wav" and "door-slam.wav"; accents are ignored.
const FTS_TOKENIZER = 'unicode61 remove_diacritics 2'
const FTS_PREFIXES = "prefix = '2 3'"
const SORT_METADATA = {
  sort_description: '$.description',
  sort_library: '$.library',
  sort_source: '$.source'
} as const
const SORT_INDEX_COLUMNS = {
  description: 'sort_description COLLATE NOCASE',
  library: 'sort_library COLLATE NOCASE',
  source: 'sort_source COLLATE NOCASE',
  category: 'category COLLATE NOCASE',
  duration: 'duration',
  channels: 'channels'
} as const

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
        tokenize = "${FTS_TOKENIZER}",
        ${FTS_PREFIXES}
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
  if (!columnNames.has('category_manual')) {
    db.exec('ALTER TABLE sounds ADD COLUMN category_manual INTEGER NOT NULL DEFAULT 0;')
  }
  if (!columnNames.has('folder')) {
    db.exec('ALTER TABLE sounds ADD COLUMN folder TEXT;')
  }

  for (const [name, type] of Object.entries({
    metadata_json: 'TEXT',
    metadata_text: 'TEXT',
    cat_id: 'TEXT COLLATE NOCASE',
    project: 'TEXT COLLATE NOCASE',
    scene: 'TEXT COLLATE NOCASE',
    mtime: 'REAL',
    file_key: 'TEXT',
    scan_token: 'TEXT',
    popularity: 'INTEGER NOT NULL DEFAULT 0 CHECK (popularity >= 0)',
    missing: 'INTEGER NOT NULL DEFAULT 0',
    catalog_version: 'INTEGER NOT NULL DEFAULT 0',
    sync_point_sample: 'INTEGER CHECK(sync_point_sample >= 0)'
  })) {
    if (!columnNames.has(name)) db.exec(`ALTER TABLE sounds ADD COLUMN ${name} ${type}`)
  }

  const backfillSorts = Object.keys(SORT_METADATA).some((name) => !columnNames.has(name))
  for (const name of Object.keys(SORT_METADATA)) {
    if (!columnNames.has(name)) db.exec(`ALTER TABLE sounds ADD COLUMN ${name} TEXT`)
  }
  const projection = Object.entries(SORT_METADATA)
    .map(([name, path]) => {
      const json = 'CASE WHEN json_valid(metadata_json) THEN metadata_json END'
      const value = `json_extract(${json}, '${path}')`
      const description = name === 'sort_description'
        ? `COALESCE(${value}, json_extract(${json}, '$.bwf.description'))` : value
      return `${name} = NULLIF(${description}, '')`
    })
    .join(', ')
  if (backfillSorts) db.exec(`UPDATE sounds SET ${projection}`)
  for (const [name, event] of [
    ['sounds_sort_ai', 'AFTER INSERT ON sounds'],
    ['sounds_sort_au', 'AFTER UPDATE OF metadata_json ON sounds WHEN old.metadata_json IS NOT new.metadata_json']
  ]) {
    const sql = `CREATE TRIGGER ${name} ${event} BEGIN UPDATE sounds SET ${projection} WHERE id = new.id; END`
    const current = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name)?.sql
    if (current !== sql) db.exec(`DROP TRIGGER IF EXISTS ${name}; ${sql}`)
  }
  // These cover both directions with stable filename ties. NULLS LAST uses the
  // index directly instead of sorting an IS NULL expression for every row.
  for (const [name, column] of Object.entries(SORT_INDEX_COLUMNS)) {
    for (const direction of ['ASC', 'DESC']) {
      db.exec(`CREATE INDEX IF NOT EXISTS idx_sort_${name}_${direction.toLowerCase()}
        ON sounds(${column} ${direction}, filename COLLATE NOCASE, id)`)
    }
  }

  db.exec(`CREATE INDEX IF NOT EXISTS idx_filename ON sounds(filename COLLATE NOCASE, id);
    CREATE INDEX IF NOT EXISTS idx_popularity ON sounds(popularity DESC, filename COLLATE NOCASE, id);
    CREATE INDEX IF NOT EXISTS idx_popularity_asc ON sounds(popularity ASC, filename COLLATE NOCASE, id);
    CREATE INDEX IF NOT EXISTS idx_catalog_version ON sounds(catalog_version, category_manual);
    CREATE INDEX IF NOT EXISTS idx_cat_id ON sounds(cat_id);
    CREATE INDEX IF NOT EXISTS idx_folder ON sounds(folder);
    CREATE INDEX IF NOT EXISTS idx_project ON sounds(project);
    CREATE INDEX IF NOT EXISTS idx_scene ON sounds(scene);
    CREATE INDEX IF NOT EXISTS idx_sample_rate ON sounds(sample_rate);`)
  db.exec(CATEGORY_INDEXES)

  // Check whether the existing FTS table already has the category/subcategory
  // columns; if not (old schema, or didn't exist yet), rebuild it.
  const ftsInfo = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'sounds_fts'").get() as
    { sql: string } | undefined
  const ftsNeedsRebuild =
    !ftsInfo ||
    !FTS_COLUMNS.every((col) => ftsInfo.sql.includes(col)) ||
    !ftsInfo.sql.includes(FTS_TOKENIZER) ||
    !ftsInfo.sql.includes(FTS_PREFIXES)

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
  const page = db.prepare(
    'SELECT id, path FROM sounds WHERE folder IS NULL AND id > ? ORDER BY id LIMIT 1000'
  )
  const update = db.prepare('UPDATE sounds SET folder = ? WHERE id = ?')
  let after = 0
  for (;;) {
    const rows = page.all(after) as { id: number; path: string }[]
    if (!rows.length) break
    for (const row of rows) update.run(relativeFolder(root, row.path), row.id)
    after = rows[rows.length - 1].id
  }
}

export function dbPathForFolder(folder: string): string {
  return join(folder, DB_FILENAME)
}

export function openDatabase(folder: string, filename = dbPathForFolder(folder)): DatabaseSync {
  const db = new DatabaseSync(filename)
  try {
    db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; PRAGMA cache_size = -32768; PRAGMA temp_store = MEMORY; BEGIN;'
    )
    db.exec(BASE_SCHEMA)
    if (
      !db
        .prepare('PRAGMA table_info(sound_groups)')
        .all()
        .some((row) => row.name === 'original_channels')
    )
      db.exec('ALTER TABLE sound_groups ADD COLUMN original_channels INTEGER NOT NULL DEFAULT 1')
    migrateIfNeeded(db, folder)
    createFtsAndTriggers(db)
    // Discard old path-based guesses before displaying a cached catalog, even offline.
    // Explicit local category edits survive; rescanning reads the embedded metadata.
    db.prepare(
      `UPDATE sounds SET category = 'Uncategorized', subcategory = NULL, confidence = 0, matched_terms = '[]'
      WHERE catalog_version < ? AND category_manual = 0 AND
      (category <> 'Uncategorized' OR subcategory IS NOT NULL OR confidence <> 0 OR
       (matched_terms IS NOT NULL AND matched_terms <> '[]'))`
    ).run(EMBEDDED_CATEGORY_VERSION)
    db.exec('COMMIT')
    db.exec('PRAGMA optimize')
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
  // On re-index, metadata is refreshed while local category edits survive.
  // category/subcategory/confidence/matched_terms are conditional: if the
  // user manually assigned a category (category_manual=1), that local choice
  // takes precedence over refreshed file metadata.
  const stmt = db.prepare(
    `INSERT INTO sounds (path, filename, duration, channels, sample_rate, filesize, category, subcategory, confidence, matched_terms, folder,
       metadata_json, metadata_text, cat_id, project, scene, mtime, file_key, scan_token, catalog_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       filename = CASE WHEN EXISTS(SELECT 1 FROM sound_groups WHERE primary_path = sounds.path) THEN sounds.filename ELSE excluded.filename END,
       folder = excluded.folder,
       sync_point_sample = CASE WHEN sounds.file_key = excluded.file_key AND sounds.sample_rate = excluded.sample_rate THEN sounds.sync_point_sample ELSE NULL END,
       duration = excluded.duration,
       channels = CASE WHEN EXISTS(SELECT 1 FROM sound_groups WHERE primary_path = sounds.path) THEN sounds.channels ELSE excluded.channels END,
       sample_rate = excluded.sample_rate,
       filesize = CASE WHEN EXISTS(SELECT 1 FROM sound_groups WHERE primary_path = sounds.path) THEN sounds.filesize ELSE excluded.filesize END,
       metadata_json = excluded.metadata_json, metadata_text = excluded.metadata_text,
       cat_id = excluded.cat_id, project = excluded.project, scene = excluded.scene,
       mtime = excluded.mtime, file_key = excluded.file_key,
       scan_token = excluded.scan_token, catalog_version = excluded.catalog_version, missing = 0,
       category = CASE WHEN sounds.category_manual = 1 THEN sounds.category ELSE excluded.category END,
       subcategory = CASE WHEN sounds.category_manual = 1 THEN sounds.subcategory ELSE excluded.subcategory END,
       confidence = CASE WHEN sounds.category_manual = 1 THEN sounds.confidence ELSE excluded.confidence END,
       matched_terms = CASE WHEN sounds.category_manual = 1 THEN sounds.matched_terms ELSE excluded.matched_terms END`
  )
  const originalGroup = db.prepare(
    'UPDATE sound_groups SET original_filename = ?, original_filesize = ?, original_channels = ? WHERE primary_path = ?'
  )
  const ownTransaction = !db.isTransaction
  if (ownTransaction) db.exec('BEGIN')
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
      if (/\.L\.(wav|bwf)$/i.test(row.path))
        originalGroup.run(row.filename, row.filesize ?? 0, row.channels ?? 1, row.path)
    }
    if (ownTransaction) db.exec('COMMIT')
  } catch (err) {
    if (ownTransaction) db.exec('ROLLBACK')
    throw err
  }
}

export type SortColumn =
  | 'filename'
  | 'description'
  | 'library'
  | 'source'
  | 'category'
  | 'duration'
  | 'popularity'
  | 'channels'
  | 'sample_rate'
  | 'filesize'
export type SortDir = 'asc' | 'desc'

export interface SearchParams {
  query: string
  channels?: number
  minChannels?: number
  category?: string
  subcategory?: string
  // Only sounds inside this folder (absolute path), including its subfolders.
  folder?: string
  minConfidence?: number
  catId?: string
  project?: string
  scene?: string
  sampleRate?: number
  availableOnly?: boolean
  sortBy?: SortColumn
  sortDir?: SortDir
  // A stable seed overrides column ordering across every result page.
  shuffleSeed?: number
  limit?: number
  offset?: number
}

// Whitelisted so sortBy can never be interpolated into raw SQL unchecked.
const SORT_COLUMN_SQL: Record<SortColumn, string> = {
  filename: 's.filename COLLATE NOCASE',
  description: 's.sort_description COLLATE NOCASE',
  library: 's.sort_library COLLATE NOCASE',
  source: 's.sort_source COLLATE NOCASE',
  category: 's.category COLLATE NOCASE',
  duration: 's.duration',
  popularity: 's.popularity',
  channels: 's.channels',
  sample_rate: 's.sample_rate',
  filesize: 's.filesize'
}

export function buildOrderByClause(sortBy: SortColumn | undefined, sortDir: SortDir | undefined): string {
  if (!sortBy) return ''
  const col = Object.hasOwn(SORT_COLUMN_SQL, sortBy) ? SORT_COLUMN_SQL[sortBy] : undefined
  if (!col) return ''
  const dir = sortDir === 'desc' ? 'DESC' : 'ASC'
  if (sortBy === 'filename') return ` ORDER BY ${col} ${dir}, s.id ${dir}`
  if (sortBy === 'popularity')
    return ` ORDER BY ${col} ${dir}, s.filename COLLATE NOCASE ASC, s.id ASC`
  // NULLs always sort last regardless of direction — an unset duration/size
  // shouldn't jump to the top just because you sorted descending.
  return ` ORDER BY ${col} ${dir} NULLS LAST, s.filename COLLATE NOCASE ASC, s.id ASC`
}

type SelectedSound = { id: number; path: string; filename: string; channels: number | null; missing: number }
export function orderedSoundSelection(db: DatabaseSync, ids: number[], sortBy?: string, sortDir?: string, shuffleSeed?: number, preserveOrder = false): Iterable<SelectedSound> {
  if (typeof preserveOrder !== 'boolean') throw new Error('Invalid selected-sound order.')
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 2000000 ||
    ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Select at least two library sounds.')
  db.exec('CREATE TEMP TABLE IF NOT EXISTS metadata_selection(id INTEGER PRIMARY KEY); DELETE FROM metadata_selection; BEGIN')
  try {
    const add = db.prepare('INSERT OR IGNORE INTO metadata_selection VALUES(?)')
    for (const id of ids) add.run(id)
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  const count = db.prepare(`SELECT count(*) AS n FROM metadata_selection b JOIN sounds s ON s.id=b.id
    WHERE NOT EXISTS(SELECT 1 FROM sound_members WHERE path=s.path)`).get()!.n
  if (count !== new Set(ids).size) throw new Error('The selected sounds changed. Select the logical library results again.')
  if (preserveOrder) {
    const selected = db.prepare('SELECT id,path,filename,channels,missing FROM sounds WHERE id=?')
    return (function* (): IterableIterator<SelectedSound> {
      for (const id of new Set(ids)) {
        const row = selected.get(id) as SelectedSound | undefined
        if (!row) throw new Error('The selected sounds changed. Select the sounds again.')
        yield row
      }
    })()
  }
  if (shuffleSeed !== undefined) registerShuffleFunction(db, shuffleSeed)
  const order = shuffleSeed === undefined
    ? buildOrderByClause(sortBy as SortColumn, sortDir as SortDir) || buildOrderByClause('filename', 'asc')
    : ' ORDER BY search_shuffle_rank(s.id, ?), s.id'
  return db.prepare(`SELECT s.id,s.path,s.filename,s.channels,s.missing FROM metadata_selection b JOIN sounds s ON s.id=b.id${order}`)
    .iterate(...(shuffleSeed === undefined ? [] : [shuffleSeed])) as unknown as Iterable<{ id: number; path: string; filename: string; channels: number | null; missing: number }>
}

export function renameCatalogMetadataPaths(db: DatabaseSync, mappings: { id: number; from: string; to: string }[]): void {
  const changes = mappings.filter(mapping => mapping.from !== mapping.to)
  if (!changes.length) return
  const find = db.prepare('SELECT path FROM sounds WHERE id=?')
  if (changes.every(mapping => find.get(mapping.id)?.path === mapping.to)) return
  if (changes.some(mapping => find.get(mapping.id)?.path !== mapping.from))
    throw new Error('The catalog paths changed during renaming.')
  const group = db.prepare('SELECT 1 FROM sound_groups WHERE primary_path=?')
  const reserved = randomUUID()
  db.exec('BEGIN IMMEDIATE')
  try {
    const stage = db.prepare('UPDATE sounds SET path=? WHERE id=?')
    for (const mapping of changes) stage.run(mapping.from + '.slip-path-' + reserved, mapping.id)
    for (const mapping of changes) {
      const physical = mapping.to.split(/[/\\]/).pop()!
      const isGroup = !!group.get(mapping.from)
      const logical = isGroup ? physical.replace(/\.L(?=\.(wav|bwf)$)/i, '') : physical
      db.prepare('UPDATE sounds SET path=?,filename=? WHERE id=?').run(mapping.to, logical, mapping.id)
      db.prepare('UPDATE sound_members SET path=? WHERE path=?').run(mapping.to, mapping.from)
      db.prepare('UPDATE sound_members SET primary_path=? WHERE primary_path=?').run(mapping.to, mapping.from)
      db.prepare('UPDATE sound_groups SET primary_path=?,original_filename=? WHERE primary_path=?')
        .run(mapping.to, physical, mapping.from)
    }
    db.exec('COMMIT')
    invalidateSearchCache(db)
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

interface SoundRowRaw {
  id: number
  path: string
  filename: string
  popularity: number
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string | null
  category_manual: number
  metadata_json?: string | null
  missing?: number
  sync_point_sample?: number | null
}

function parseRow({ metadata_json, sync_point_sample, ...row }: SoundRowRaw): SoundRow {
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
    ...(sync_point_sample != null && Number.isSafeInteger(row.sample_rate) && row.sample_rate! > 0 && Number.isSafeInteger(sync_point_sample) && sync_point_sample >= 0
      ? { syncPoint: { sample: sync_point_sample, sampleRate: row.sample_rate! } } : {}),
    matched_terms: matchedTerms,
    category_manual: row.category_manual === 1,
    metadata: metadata_json ? (JSON.parse(metadata_json) as MediaMetadata) : undefined,
    missing: row.missing === 1
  }
}

export function getSoundByPath(db: DatabaseSync, path: string): SoundRow | null {
  const row = db
    .prepare(
      `SELECT id, filename, path, duration, channels, sample_rate, filesize, popularity,
              category, subcategory, confidence, matched_terms, category_manual, metadata_json, missing, sync_point_sample
       FROM sounds WHERE path = COALESCE((SELECT primary_path FROM sound_members WHERE path = ?), ?)`
    )
    .get(path, path) as SoundRowRaw | undefined
  return row ? parseRow(row) : null
}

// Refresh only edited files. Keep IDs, Popularity, scan state and split membership.
export function updateEmbeddedMetadata(
  db: DatabaseSync,
  rows: { path: string; metadata: MediaMetadata; filesize: number; mtime: number; fileKey: string }[],
  group?: SplitAudioSource,
  priorStates?: SoundState[]
): void {
  const update = db.prepare(`UPDATE sounds SET metadata_json=?, metadata_text=?,
    category=?, subcategory=?, confidence=?, category_manual=0, matched_terms='[]',
    filesize=?, mtime=?, file_key=?, catalog_version=?, missing=0 WHERE path=?`)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      const metadata = row.metadata
      if (update.run(JSON.stringify(metadata), searchableMetadata(metadata) || null,
        metadata.category || 'Uncategorized', metadata.subcategory || null, metadata.category ? 1 : 0,
        row.filesize, row.mtime, row.fileKey, CATALOG_METADATA_VERSION, row.path).changes !== 1)
        throw new Error('The edited file is no longer in the catalog.')
    }
    if (group) {
      db.prepare('UPDATE sound_groups SET original_filesize=?, version=? WHERE primary_path=?')
        .run(group.primarySize, group.version, group.primary)
      db.prepare('UPDATE sounds SET filesize=? WHERE path=?').run(group.filesize, group.primary)
    }
    if (priorStates) restoreSoundStates(db, priorStates)
    db.exec('COMMIT')
    invalidateSearchCache(db)
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

// Manually assigns a category/subcategory to a sound, marking it so a future
// reindex's metadata refresh won't overwrite the choice.
export function setCategory(
  db: DatabaseSync,
  path: string,
  category: string,
  subcategory: string | null
): void {
  db.prepare(
    `UPDATE sounds
     SET category = ?, subcategory = ?, confidence = 1, category_manual = 1
     WHERE path = ?`
  ).run(category, subcategory, path)
}

export function setCategories(
  db: DatabaseSync,
  paths: string[],
  category: string,
  subcategory: string | null
): void {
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

// Clears the local override and restores the category indexed from the file.
export function clearCategory(db: DatabaseSync, path: string): void {
  clearCategories(db, [path])
}

export function clearCategories(db: DatabaseSync, paths: string[]): void {
  const stmt = db.prepare(
    `UPDATE sounds
     SET category = COALESCE(NULLIF(json_extract(metadata_json, '$.category'), ''), 'Uncategorized'),
         subcategory = NULLIF(json_extract(metadata_json, '$.subcategory'), ''),
         confidence = CASE WHEN NULLIF(json_extract(metadata_json, '$.category'), '') IS NOT NULL THEN 1 ELSE 0 END,
         matched_terms = NULL, category_manual = 0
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

const statements = new WeakMap<DatabaseSync, Map<string, ReturnType<DatabaseSync['prepare']>>>()
function statement(db: DatabaseSync, sql: string): ReturnType<DatabaseSync['prepare']> {
  let cache = statements.get(db)
  if (!cache) {
    cache = new Map()
    statements.set(db, cache)
  }
  let prepared = cache.get(sql)
  if (!prepared) {
    prepared = db.prepare(sql)
    if (cache.size >= 64) cache.delete(cache.keys().next().value!)
    cache.set(sql, prepared)
  }
  return prepared
}

function soundFilters(
  db: DatabaseSync,
  params: SearchParams
): { clauses: string[]; args: (string | number)[] } {
  const clauses: string[] = []
  if (statement(db, 'SELECT 1 FROM sound_members LIMIT 1').get())
    clauses.push('NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path = s.path)')
  const args: (string | number)[] = []
  for (const [column, value] of [
    ['channels', params.channels],
    ['category', params.category],
    ['subcategory', params.subcategory],
    ['cat_id', params.catId],
    ['project', params.project],
    ['scene', params.scene],
    ['sample_rate', params.sampleRate]
  ] as const) {
    if (value === undefined) continue
    clauses.push(`s.${column} = ?`)
    args.push(value)
  }
  if (params.minChannels !== undefined) {
    clauses.push('s.channels >= ?')
    args.push(params.minChannels)
  }
  if (params.folder) {
    clauses.push('s.path >= ? AND s.path < ?')
    args.push(...folderRange(params.folder))
  }
  if (params.minConfidence !== undefined) {
    clauses.push('s.confidence >= ?')
    args.push(params.minConfidence)
  }
  if (params.availableOnly) clauses.push('s.missing = 0')
  return { clauses, args }
}

const FTS_BROAD_THRESHOLD = 50_000
const ftsMatches = new WeakMap<DatabaseSync, { version: string; match: string; count: number }>()
const shuffledMatches = new WeakMap<DatabaseSync, { version: string; key: string }>()
const shuffleFunctions = new WeakSet<DatabaseSync>()
const temporaryChanges = new WeakMap<DatabaseSync, number>()
export function invalidateSearchCache(db: DatabaseSync): void {
  ftsMatches.delete(db)
  shuffledMatches.delete(db)
}
function dataVersion(db: DatabaseSync): string {
  return JSON.stringify([
    statement(db, 'PRAGMA data_version').get(),
    Number(statement(db, 'SELECT total_changes() AS n').get()!.n) - (temporaryChanges.get(db) ?? 0)
  ])
}
// Temporary query caches must not invalidate one another as they materialize IDs.
function changeTemporary(db: DatabaseSync, sql: string, ...args: (string | number)[]): number {
  const result = statement(db, sql).run(...args)
  temporaryChanges.set(db, (temporaryChanges.get(db) ?? 0) + Number(result.changes))
  return Number(result.changes)
}
function prepareFtsMatches(db: DatabaseSync, match: string): number {
  const current = dataVersion(db)
  const before = JSON.stringify(statement(db, 'PRAGMA data_version').get())
  const cached = ftsMatches.get(db)
  if (cached?.version === current && cached.match === match) return cached.count
  db.exec('CREATE TEMP TABLE IF NOT EXISTS search_matches(id INTEGER PRIMARY KEY) WITHOUT ROWID')
  ftsMatches.delete(db)
  changeTemporary(db, 'DELETE FROM temp.search_matches')
  const count = changeTemporary(db, 'INSERT INTO temp.search_matches SELECT rowid FROM sounds_fts WHERE sounds_fts MATCH ?', match)
  if (before === JSON.stringify(statement(db, 'PRAGMA data_version').get())) {
    ftsMatches.set(db, { version: dataVersion(db), match, count })
  }
  return count
}

function sortIndex(params: SearchParams): string | undefined {
  const column = params.sortBy ?? 'filename'
  if (column === 'filename') return 'idx_filename'
  if (column === 'popularity')
    return params.sortDir === 'desc' ? 'idx_popularity' : 'idx_popularity_asc'
  return Object.hasOwn(SORT_INDEX_COLUMNS, column)
    ? `idx_sort_${column}_${params.sortDir === 'desc' ? 'desc' : 'asc'}`
    : undefined
}

function matchingSource(
  db: DatabaseSync,
  params: SearchParams,
  selection = false
): { sql: string; args: (string | number)[]; id: string } {
  const { clauses, args } = soundFilters(db, params)
  const match = ftsQuery(params.query)
  let source = 'sounds s'
  let id = 's.id'
  if (match) {
    const selectiveFilter = !!(
      params.category ||
      params.subcategory ||
      params.catId ||
      params.project ||
      params.scene ||
      params.folder ||
      params.sampleRate ||
      params.minConfidence !== undefined
    )
    const filtered = selectiveFilter
      ? (
          statement(
            db,
            `SELECT count(*) AS n FROM
      (SELECT 1 FROM sounds s WHERE ${clauses.join(' AND ')} LIMIT 50001)`
          ).get(...args) as { n: number }
        ).n
      : 50001
    if (!filtered) clauses.push('0')
    else {
      // Materialize document IDs once per query/version, never full sound rows.
      // Repeated FTS prefix probes per candidate are much slower for broad terms.
      const count = prepareFtsMatches(db, match)
      const index = sortIndex(params)
      if (
        filtered <= FTS_BROAD_THRESHOLD ||
        (!selection && !selectiveFilter && index && count > FTS_BROAD_THRESHOLD)
      ) {
        if (filtered > FTS_BROAD_THRESHOLD) source = `sounds s INDEXED BY ${index}`
        clauses.push('EXISTS (SELECT 1 FROM temp.search_matches m WHERE m.id = s.id)')
      } else {
        source = 'temp.search_matches m CROSS JOIN sounds s ON s.id = m.id'
        id = 'm.id'
      }
    }
  }
  return { sql: source + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''), args, id }
}

const ROW_COLUMNS = `s.id, s.path, s.filename, s.duration, s.channels, s.sample_rate,
  s.filesize, s.popularity, s.category, s.subcategory, s.confidence, s.matched_terms, s.category_manual, s.sync_point_sample`
export const MAX_SEARCH_PAGE = 1000
function pageSize(value?: number): number {
  return Number.isSafeInteger(value) && value! > 0 ? Math.min(MAX_SEARCH_PAGE, value!) : 50
}

function registerShuffleFunction(db: DatabaseSync, seed: unknown): void {
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new Error('Invalid shuffle seed')
  if (!shuffleFunctions.has(db)) {
    // An integer avalanche hash gives repeatable random ranks. Rebuilding after
    // metadata/Popularity changes preserves relative order; ties use the row ID.
    db.function('search_shuffle_rank', { deterministic: true }, (id, seed) => {
      const value = Number(id)
      let rank = (value >>> 0) ^ Math.imul(Math.floor(value / 0x100000000), 0x9e3779b1) ^ Number(seed)
      rank = Math.imul(rank ^ (rank >>> 16), 0x7feb352d)
      rank = Math.imul(rank ^ (rank >>> 15), 0x846ca68b)
      return (rank ^ (rank >>> 16)) >>> 0
    })
    shuffleFunctions.add(db)
  }
}

function prepareShuffledMatches(db: DatabaseSync, params: SearchParams): void {
  const seed = params.shuffleSeed
  registerShuffleFunction(db, seed)
  const { sql, args, id } = matchingSource(db, params, true)
  const key = JSON.stringify([ftsQuery(params.query), sql, args, seed])
  const cached = shuffledMatches.get(db)
  if (cached?.key === key && cached.version === dataVersion(db)) return
  db.exec('CREATE TEMP TABLE IF NOT EXISTS search_shuffle(position INTEGER PRIMARY KEY, sound_id INTEGER NOT NULL)')
  shuffledMatches.delete(db)
  changeTemporary(db, 'DELETE FROM temp.search_shuffle')
  const before = JSON.stringify(statement(db, 'PRAGMA data_version').get())
  changeTemporary(db, `INSERT INTO temp.search_shuffle(sound_id)
    SELECT ${id} FROM ${sql} ORDER BY search_shuffle_rank(${id}, ?), ${id}`, ...args, seed!)
  if (before === JSON.stringify(statement(db, 'PRAGMA data_version').get()))
    shuffledMatches.set(db, { key, version: dataVersion(db) })
}

function searchPage(db: DatabaseSync, params: SearchParams, tableOnly: boolean): SoundRow[] {
  const offset = Number.isSafeInteger(params.offset) && params.offset! >= 0 ? params.offset! : 0
  const metadata = tableOnly
    ? `json_object('library', COALESCE(s.sort_library, ''), 'source', COALESCE(s.sort_source, ''),
    'description', COALESCE(s.sort_description, '')) AS metadata_json`
    : 's.metadata_json'
  let rows: SoundRowRaw[]
  if (params.shuffleSeed !== undefined) {
    prepareShuffledMatches(db, params)
    rows = statement(db, `SELECT ${ROW_COLUMNS}, ${metadata}, s.missing
      FROM temp.search_shuffle r CROSS JOIN sounds s ON s.id = r.sound_id
      WHERE r.position > ? ORDER BY r.position LIMIT ?`)
      .all(offset, pageSize(params.limit)) as unknown as SoundRowRaw[]
  } else {
    const { sql, args } = matchingSource(db, params)
    rows = statement(db, `SELECT ${ROW_COLUMNS}, ${metadata}, s.missing
      FROM ${sql}${buildOrderByClause(params.sortBy, params.sortDir)} LIMIT ? OFFSET ?`)
      .all(...args, pageSize(params.limit), offset) as unknown as SoundRowRaw[]
  }
  return rows.map(parseRow)
}

export function searchSounds(db: DatabaseSync, params: SearchParams): SoundRow[] {
  return searchPage(db, params, false)
}
export function searchTablePage(db: DatabaseSync, params: SearchParams): SoundRow[] {
  return searchPage(db, params, true)
}

// Selection keeps only the fields actions need and advances by stable row ID.
// No metadata JSON or unbounded SQL/IPC result is materialized for Ctrl+A.
export function searchSelectionPage(
  db: DatabaseSync,
  params: SearchParams,
  afterId = 0
): SoundRow[] {
  if (!Number.isSafeInteger(afterId) || afterId < 0) throw new Error('Invalid selection cursor')
  const { sql, args, id } = matchingSource(db, params, true)
  const join = sql.includes(' WHERE ') ? ' AND ' : ' WHERE '
  const rows = statement(
    db,
    `SELECT ${ROW_COLUMNS}, s.missing FROM ${sql}${join}${id} > ?
    ORDER BY ${id} LIMIT ?`
  ).all(...args, afterId, MAX_SEARCH_PAGE) as unknown as SoundRowRaw[]
  return rows.map(parseRow)
}

export function countMatchingSounds(db: DatabaseSync, params: SearchParams): number {
  const match = ftsQuery(params.query)
  const filters = soundFilters(db, params)
  if (!filters.clauses.length) {
    return match
      ? (
          statement(db, 'SELECT count(*) AS n FROM sounds_fts WHERE sounds_fts MATCH ?').get(
            match
          ) as { n: number }
        ).n
      : countSounds(db)
  }
  if (match) {
    prepareFtsMatches(db, match)
    filters.clauses.push('EXISTS (SELECT 1 FROM temp.search_matches m WHERE m.id = s.id)')
  }
  return (
    statement(db, `SELECT count(*) AS n FROM sounds s WHERE ${filters.clauses.join(' AND ')}`).get(
      ...filters.args
    ) as { n: number }
  ).n
}

export function catalogCounts(db: DatabaseSync): CatalogCounts {
  // One consistent snapshot: split members are physical files, while only their
  // primary row counts as a sound. Availability is separate from scan success.
  return db.prepare(`SELECT count(*) AS physicalFiles,
    count(CASE WHEN m.path IS NULL THEN 1 END) AS sounds,
    count(CASE WHEN coalesce(s.missing,0)=0 THEN 1 END) AS availablePhysicalFiles,
    count(CASE WHEN m.path IS NULL AND coalesce(s.missing,0)=0 THEN 1 END) AS availableSounds
    FROM sounds s LEFT JOIN sound_members m ON m.path=s.path`).get() as unknown as CatalogCounts
}

export function countSounds(db: DatabaseSync): number {
  const row = db
    .prepare(
      'SELECT (SELECT COUNT(*) FROM sounds) - (SELECT COUNT(*) FROM sound_members sm JOIN sounds s ON s.path = sm.path) as c'
    )
    .get() as { c: number }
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
       FROM sounds s WHERE NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path = s.path)
       GROUP BY category, subcategory
       ORDER BY count DESC`
    )
    .all() as { category: string; subcategory: string | null; count: number }[]
  return rows
}

// User-editable state of a sound, captured before and after an edit for undo/redo.
export interface SoundState {
  path: string
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  category_manual: boolean
}

export function getSoundStates(db: DatabaseSync, paths: string[]): SoundState[] {
  const stmt = db.prepare(
    `SELECT path, category, subcategory, confidence, matched_terms, category_manual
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
        }
      | undefined
    if (!r) continue
    out.push({
      path: r.path,
      category: r.category,
      subcategory: r.subcategory,
      confidence: r.confidence,
      matched_terms: r.matched_terms ? JSON.parse(r.matched_terms) : [],
      category_manual: r.category_manual === 1
    })
  }
  return out
}

export function restoreSoundStates(db: DatabaseSync, states: SoundState[]): void {
  const stmt = db.prepare(
    `UPDATE sounds SET category = ?, subcategory = ?, confidence = ?, matched_terms = ?,
       category_manual = ? WHERE path = ?`
  )
  // Metadata rollback restores local categories in the same transaction as file metadata.
  const ownTransaction = !db.isTransaction
  if (ownTransaction) db.exec('BEGIN')
  try {
    for (const s of states) {
      stmt.run(
        s.category,
        s.subcategory,
        s.confidence,
        JSON.stringify(s.matched_terms),
        s.category_manual ? 1 : 0,
        s.path
      )
    }
    if (ownTransaction) db.exec('COMMIT')
  } catch (err) {
    if (ownTransaction) db.exec('ROLLBACK')
    throw err
  }
}

// Preserve physical rows and their usage history; only complete, validated split sets become logical sounds.
export function reconcileSplitSources(db: DatabaseSync, groups: SplitAudioSource[]): void {
  const old = db.prepare('SELECT primary_path, version FROM sound_groups').all()
  const versions = new Map(groups.map((group) => [group.primary, group.version]))
  const previous = new Map(old.map((row) => [String(row.primary_path), row.version]))
  const removed = old.filter((row) => versions.get(String(row.primary_path)) !== row.version)
  const changed = groups.filter((group) => previous.get(group.primary) !== group.version)
  if (!removed.length && !changed.length) return
  const ownTransaction = !db.isTransaction
  if (ownTransaction) db.exec('BEGIN')
  try {
    const restore =
      db.prepare(`UPDATE sounds SET channels = (SELECT original_channels FROM sound_groups WHERE primary_path = sounds.path),
      filename = (SELECT original_filename FROM sound_groups WHERE primary_path = sounds.path),
      filesize = (SELECT original_filesize FROM sound_groups WHERE primary_path = sounds.path) WHERE path = ?`)
    const removeMembers = db.prepare('DELETE FROM sound_members WHERE primary_path = ?')
    const removeGroup = db.prepare('DELETE FROM sound_groups WHERE primary_path = ?')
    for (const row of removed) {
      restore.run(row.primary_path as string)
      removeMembers.run(row.primary_path as string)
      removeGroup.run(row.primary_path as string)
    }
    const groupRow = db.prepare(
      'INSERT INTO sound_groups(primary_path, original_filename, original_filesize, version, original_channels) VALUES (?, ?, ?, ?, 1)'
    )
    const member = db.prepare('INSERT INTO sound_members VALUES (?, ?)')
    const display = db.prepare(
      'UPDATE sounds SET channels = ?, filename = ?, filesize = ? WHERE path = ?'
    )
    for (const group of changed) {
      groupRow.run(
        group.primary,
        group.primary.split(/[/\\]/).pop()!,
        group.primarySize,
        group.version
      )
      display.run(group.channels, group.filename, group.filesize, group.primary)
      for (const path of group.paths.slice(1)) member.run(path, group.primary)
    }
    if (ownTransaction) db.exec('COMMIT')
  } catch (error) {
    if (ownTransaction) db.exec('ROLLBACK')
    throw error
  }
}
