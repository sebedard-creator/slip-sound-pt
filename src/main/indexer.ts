import { randomUUID } from 'node:crypto'
import { access, lstat, opendir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { constants } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { ScanResult } from '../shared/catalog'
import type { LibraryUpdateProgress, LibraryUpdateStatus } from '../shared/libraryUpdate'
import { insertSounds, reconcileSplitSources, relativeFolder, type InsertableSound } from './db'
import { audioFileKey, audioSourceVersion, splitAudioSource, type SplitAudioSource } from './audioSource'
import { CATALOG_METADATA_VERSION, readCatalogMedia } from './mediaMetadata'

const AUDIO_EXTS = new Set(['.wav', '.bwf', '.mp3', '.ogg', '.flac', '.aiff', '.aif', '.m4a'])
const BATCH_SIZE = 250

export async function sourceIdentity(root: string): Promise<{ key: string; device: bigint }> {
  const info = await stat(root, { bigint: true })
  if (!info.isDirectory()) throw new Error('The media source is not a folder')
  return { key: `${info.dev}:${info.ino}:${info.birthtimeNs}`, device: info.dev }
}

export function sameSourceIdentity(left: string, right: string): boolean {
  if (left === right) return true
  if (process.platform !== 'darwin') return false

  const pattern = /^(\d+:\d+:)(-?\d+)$/
  const a = pattern.exec(left)
  const b = pattern.exec(right)
  if (!a || !b || a[1] !== b[1]) return false

  // macOS runtimes can round the same APFS birth time by a fraction of a microsecond.
  const difference = BigInt(a[2]) - BigInt(b[2])
  return difference > -1000n && difference < 1000n
}

export function identityDifferences(saved: string, observed: string): string[] {
  const previous = saved.split(':')
  const current = observed.split(':')
  return ['device number', 'folder ID', 'folder creation time'].filter((_, i) => previous[i] !== current[i])
}

type Source = { folder: string; identity: string; openedAt?: number }
const sourceProbes = new WeakMap<Source, Promise<string | null>>()

export async function libraryOfflineReason(source: Source): Promise<string | null> {
  let probe = sourceProbes.get(source)
  if (!probe) {
    probe = access(source.folder, constants.R_OK | constants.X_OK)
      .then(() => sourceIdentity(source.folder))
      .then(identity => sameSourceIdentity(identity.key, source.identity) ? null :
        'The folder is accessible, but its disk or folder identity has changed. Changed: ' +
        identityDifferences(source.identity, identity.key).join(', ') + '.')
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EACCES' || error.code === 'EPERM')
          return 'Access denied. Allow Slip Sound PT to read this folder, then retry.'
        if (error.code === 'ENOENT') return 'The saved folder path was not found.'
        return 'Cannot read the library folder. ' + (error.code || error.message)
      })
      .finally(() => sourceProbes.delete(source))
    sourceProbes.set(source, probe)
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([probe, new Promise<string>(resolve => {
      timeout = setTimeout(() => resolve('The library drive took too long to respond. Retry when it is ready.'), 2000)
    })])
  } finally { clearTimeout(timeout) }
}

export async function catalogOnline(source: Source): Promise<boolean> {
  return (await libraryOfflineReason(source)) === null
}

const UPDATE_KEY = 'library-update'

export function invalidateLibraryUpdate(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
  db.prepare('DELETE FROM settings WHERE key=?').run(UPDATE_KEY)
}

function readUpdate(db: DatabaseSync): LibraryUpdateProgress | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(UPDATE_KEY)
  if (!row) return undefined
  try {
    const value = JSON.parse(String(row.value)) as LibraryUpdateProgress
    if (!value || typeof value !== 'object' ||
      !['discover', 'index', 'finalize', 'complete'].includes(value.stage) ||
      ['root', 'identity', 'token'].some(key => typeof value[key] !== 'string' || !value[key]) ||
      (['metadataVersion', 'total', 'done', 'added', 'updated', 'unchanged', 'failed', 'errors', 'foldersDone', 'foldersRemaining', 'durationMs'] as const)
        .some(key => !Number.isSafeInteger(value[key]) || value[key] < 0) ||
      value.done > value.total || value.added + value.updated + value.unchanged + value.failed !== value.done ||
      (value.stage === 'discover' && value.done !== 0) ||
      (['finalize', 'complete'].includes(value.stage) && value.done !== value.total) ||
      (value.lastError !== undefined && typeof value.lastError !== 'string')) throw new Error('Invalid update position.')
    return value
  } catch { throw new Error('Saved library update progress is invalid; existing indexed media has been retained.') }
}

type IndexedFile = { path: string; kind: 'added' | 'updated' | 'unchanged' | 'failed'; row?: InsertableSound; group?: SplitAudioSource; error?: string }

// Durable queues live beside the catalog, never in the soundbank. Directory reads and file batches
// are bounded; a restart repeats at most the unfinished directory and uncommitted metadata batch.
export class LibraryUpdate {
  private controller?: AbortController
  private task?: Promise<LibraryUpdateStatus>
  private state: LibraryUpdateStatus
  private timer?: ReturnType<typeof setTimeout>
  private lastNotification = 0
  private savedAt = 0
  private interrupted = false

  constructor(private db: DatabaseSync, private root: string, private expectedIdentity?: string,
    private notify: (status: LibraryUpdateStatus) => void = () => {}) {
    db.exec(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_update_files(path TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS library_update_dirs(path TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS library_update_groups(path TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID;`)
    const progress = readUpdate(db)
    this.state = { library: root, phase: 'idle', progress: progress?.root === root ? progress : undefined,
      message: progress?.root === root ? progress.stage === 'complete' ? 'Previous library update finished.' : 'Saved update ready to resume.' : 'Ready to update this library.' }
  }
  status(): LibraryUpdateStatus { return this.state }
  result(): ScanResult {
    const p = this.state.progress
    return { fileCount: p ? p.done - p.failed : 0, durationMs: p?.durationMs ?? 0,
      complete: p?.stage === 'complete' && p.failed + p.errors === 0,
      errors: p ? p.failed + p.errors : this.interrupted ? 0 : 1,
      ...(this.interrupted || (p && p.stage !== 'complete') ? { stopped: true } : {}) }
  }
  private report(patch: Partial<LibraryUpdateStatus>, immediate = false): void {
    this.state = { ...this.state, ...patch }
    if (immediate || Date.now() - this.lastNotification >= 150) {
      clearTimeout(this.timer); this.timer = undefined
      this.lastNotification = Date.now(); this.notify(this.state)
    } else if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.report({}, true) }, 150)
  }
  private save(progress: LibraryUpdateProgress): void {
    const now = Date.now()
    progress = { ...progress, durationMs: progress.durationMs + Math.max(0, now - this.savedAt) }
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(UPDATE_KEY, JSON.stringify(progress))
    this.savedAt = now; this.state = { ...this.state, progress }
  }
  private transaction(work: () => void): void {
    this.db.exec('BEGIN')
    const previous = this.state, savedAt = this.savedAt
    try { work(); this.db.exec('COMMIT') }
    catch (error) { this.db.exec('ROLLBACK'); this.state = previous; this.savedAt = savedAt; throw error }
  }
  start(): Promise<LibraryUpdateStatus> {
    if (this.task) return Promise.reject(new Error('A library update is already running.'))
    this.interrupted = false
    const controller = new AbortController(); this.controller = controller
    this.task = this.run(controller.signal).finally(() => { this.task = undefined; this.controller = undefined })
    return this.task
  }
  async stop(): Promise<LibraryUpdateStatus> {
    if (this.controller && this.state.phase !== 'idle') {
      this.interrupted = true
      this.report({ phase: 'stopping', message: 'Stopping after the current file and saving progress…' }, true)
      this.controller.abort()
      await this.task?.catch(() => {})
    }
    return this.state
  }
  private async verifySource(): Promise<{ key: string; device: bigint }> {
    const identity = await sourceIdentity(this.root)
    if (this.expectedIdentity && !sameSourceIdentity(identity.key, this.expectedIdentity)) throw new Error('The library source identity changed. Reconnect the original media drive.')
    const saved = this.state.progress
    if (saved && saved.root === this.root && !sameSourceIdentity(saved.identity, identity.key)) throw new Error('The library drive changed. Reconnect the original media drive.')
    return identity
  }
  private async run(signal: AbortSignal): Promise<LibraryUpdateStatus> {
    this.savedAt = Date.now()
    this.report({ phase: 'discovering', currentPath: undefined, message: 'Checking the library source…' }, true)
    try {
      const identity = await this.verifySource()
      signal.throwIfAborted()
      const previous = this.state.progress
      if (!previous || previous.stage === 'complete' || previous.metadataVersion !== CATALOG_METADATA_VERSION) {
        this.transaction(() => {
          this.db.exec('DELETE FROM library_update_files; DELETE FROM library_update_dirs; DELETE FROM library_update_groups')
          this.db.prepare('INSERT INTO library_update_dirs VALUES(?)').run(this.root)
          this.save({ root: this.root, identity: identity.key, metadataVersion: CATALOG_METADATA_VERSION,
            token: randomUUID(), stage: 'discover', total: 0, done: 0, added: 0, updated: 0, unchanged: 0,
            failed: 0, errors: 0, foldersDone: 0, foldersRemaining: 1, durationMs: 0 })
        })
      }
      if (this.state.progress!.stage === 'discover') await this.discover(identity.device, signal)
      if (!signal.aborted && this.state.progress!.stage === 'index') await this.index(identity.device, signal)
      if (!signal.aborted && this.state.progress!.stage === 'finalize') await this.finalize(signal)
      if (signal.aborted) this.save(this.state.progress!)
      const p = this.state.progress!
      this.report({ phase: 'idle', currentPath: undefined, message: signal.aborted
        ? 'Update stopped. Resume continues from saved progress.'
        : p.failed + p.errors ? 'Update finished with errors. Existing unavailable entries were retained.' : 'Library update complete.' }, true)
      return this.state
    } catch (error) {
      this.report({ phase: 'idle', currentPath: undefined, message: signal.aborted
        ? 'Update stopped. Resume continues from saved progress.'
        : `Update stopped: ${error instanceof Error ? error.message : String(error)}` }, true)
      if (!signal.aborted) throw error
      return this.state
    }
  }
  private async discover(device: bigint, signal: AbortSignal): Promise<void> {
    this.report({ phase: 'discovering', message: 'Discovering audio files. The total is known after all folders have been checked.' }, true)
    const next = this.db.prepare('SELECT path FROM library_update_dirs ORDER BY path LIMIT 1')
    const addFile = this.db.prepare('INSERT OR IGNORE INTO library_update_files VALUES(?)')
    const addDir = this.db.prepare('INSERT OR IGNORE INTO library_update_dirs VALUES(?)')
    while (!signal.aborted) {
      const directory = next.get() as { path: string } | undefined
      if (!directory) { this.save({ ...this.state.progress!, stage: 'index' }); return }
      await this.verifySource()
      this.report({ currentPath: directory.path })
      let entries: { path: string; directory: boolean }[] = []
      const flush = (): void => {
        if (!entries.length) return
        this.transaction(() => {
          let files = 0, directories = 0
          for (const entry of entries) {
            const result = (entry.directory ? addDir : addFile).run(entry.path)
            if (entry.directory) directories += Number(result.changes); else files += Number(result.changes)
          }
          const p = this.state.progress!
          this.save({ ...p, total: p.total + files, foldersRemaining: p.foldersRemaining + directories })
        })
        entries = []; this.report({})
      }
      let failure: string | undefined
      try {
        const info = await lstat(directory.path, { bigint: true })
        if (!info.isDirectory() || info.dev !== device) throw new Error('Folder is outside the selected filesystem or unavailable.')
        const handle = await opendir(directory.path)
        // Directory handles stream entries. Walk only the selected filesystem and
        // ignore symlinks so a library cannot silently cross into another source.
        for await (const entry of handle) {
          if (signal.aborted) break
          if (entry.name.startsWith('.')) continue
          if (entry.isDirectory() || (entry.isFile() && AUDIO_EXTS.has(extname(entry.name).toLowerCase())))
            entries.push({ path: join(directory.path, entry.name), directory: entry.isDirectory() })
          if (entries.length >= BATCH_SIZE) { flush(); await new Promise<void>(resolve => setImmediate(resolve)) }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code && !['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(code)) throw error
        failure = `${directory.path}: ${error instanceof Error ? error.message : String(error)}`
      }
      await this.verifySource()
      flush()
      if (signal.aborted) return // An unfinished directory is revisited; INSERT OR IGNORE deduplicates its entries.
      this.transaction(() => {
        this.db.prepare('DELETE FROM library_update_dirs WHERE path=?').run(directory.path)
        const p = this.state.progress!
        this.save({ ...p, foldersDone: p.foldersDone + 1, foldersRemaining: p.foldersRemaining - 1,
          errors: p.errors + Number(!!failure), ...(failure ? { lastError: failure } : {}) })
      })
      this.report({}); await new Promise<void>(resolve => setImmediate(resolve))
    }
  }
  private async index(device: bigint, signal: AbortSignal): Promise<void> {
    this.report({ phase: 'indexing', message: 'Reading new or changed metadata; unchanged files are retained.' }, true)
    const page = this.db.prepare('SELECT path FROM library_update_files ORDER BY path LIMIT 250')
    const old = this.db.prepare('SELECT file_key,catalog_version FROM sounds WHERE path=?')
    const touch = this.db.prepare('UPDATE sounds SET scan_token=?,missing=0 WHERE path=?')
    const remove = this.db.prepare('DELETE FROM library_update_files WHERE path=?')
    const group = this.db.prepare('INSERT OR REPLACE INTO library_update_groups VALUES(?,?)')
    while (!signal.aborted) {
      await this.verifySource()
      const paths = page.all() as { path: string }[]
      if (!paths.length) { this.save({ ...this.state.progress!, stage: 'finalize' }); return }
      const batch: IndexedFile[] = []
      for (const { path } of paths) {
        if (signal.aborted) break
        this.report({ currentPath: path })
        try {
          const info = await lstat(path, { bigint: true })
          if (!info.isFile() || info.dev !== device) throw new Error('Audio is unavailable or outside the selected filesystem.')
          const key = audioFileKey(info), previous = old.get(path)
          const split = /\.L\.(wav|bwf)$/i.test(path) ? await splitAudioSource(path) : undefined
          if (previous?.file_key === key && previous.catalog_version === CATALOG_METADATA_VERSION) {
            batch.push({ path, kind: 'unchanged', group: split })
          } else {
            const { audio, metadata } = await readCatalogMedia(path, Number(info.size))
            const verified = await lstat(path, { bigint: true })
            if (verified.dev !== info.dev || !verified.isFile() || audioFileKey(verified) !== key) throw new Error('Audio changed while its metadata was being read.')
            batch.push({ path, kind: previous ? 'updated' : 'added', group: split, row: {
              path, filename: basename(path), duration: audio.duration, channels: audio.channels, sample_rate: audio.sampleRate,
              filesize: Number(info.size), category: metadata.category ?? 'Uncategorized', subcategory: metadata.subcategory ?? null,
              confidence: metadata.category ? 1 : 0, matched_terms: [], folder: relativeFolder(this.root, path), metadata,
              mtime: Number(info.mtimeMs), fileKey: key, scanToken: this.state.progress!.token, catalogVersion: CATALOG_METADATA_VERSION
            } })
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code && !['ENOENT', 'EACCES', 'EPERM'].includes(code)) throw error
          batch.push({ path, kind: 'failed', error: `${path}: ${error instanceof Error ? error.message : String(error)}` })
        }
        if (Date.now() - this.savedAt > 250) break
      }
      await this.verifySource()
      this.transaction(() => {
        const p = { ...this.state.progress! }
        insertSounds(this.db, batch.flatMap(item => item.row ? [item.row] : []))
        for (const item of batch) {
          if (item.kind === 'unchanged') touch.run(p.token, item.path)
          if (item.group) group.run(item.group.primary, JSON.stringify(item.group))
          remove.run(item.path); p.done++; p[item.kind]++
          if (item.error) p.lastError = item.error
        }
        this.save(p)
      })
      this.report({}); await new Promise<void>(resolve => setImmediate(resolve))
    }
  }
  private async finalize(signal: AbortSignal): Promise<void> {
    this.report({ phase: 'finalizing', currentPath: undefined, message: 'Validating split files and updating availability…' }, true)
    const p = this.state.progress!, groups = (this.db.prepare('SELECT value FROM library_update_groups').all() as { value: string }[])
      .map(row => JSON.parse(row.value) as SplitAudioSource)
    let errors = 0, lastError: string | undefined
    if (!p.failed && !p.errors) for (const group of groups) {
      if (signal.aborted) return
      this.report({ currentPath: group.primary })
      try { if (await audioSourceVersion(group.primary) !== group.version) throw new Error('Split audio changed during the update.') }
      catch (error) { errors++; lastError = `${group.primary}: ${error instanceof Error ? error.message : String(error)}` }
    }
    await this.verifySource()
    if (signal.aborted) return
    this.report({ currentPath: undefined }, true)
    await new Promise<void>(resolve => setImmediate(resolve))
    if (signal.aborted) return
    // FTS5 maintains the index through catalog triggers and incremental segment merges.
    this.transaction(() => {
      if (!p.failed && !p.errors && !errors) {
        reconcileSplitSources(this.db, groups)
        // Only a complete walk may mark an absent file. Keep the record and user edits.
        this.db.prepare('UPDATE sounds SET missing=1 WHERE missing=0 AND scan_token IS NOT ?').run(p.token)
      }
      this.save({ ...p, stage: 'complete', errors: p.errors + errors, ...(lastError ? { lastError } : {}) })
      this.db.exec('DELETE FROM library_update_files; DELETE FROM library_update_dirs; DELETE FROM library_update_groups')
    })
  }
}

export async function reindexFolder(db: DatabaseSync, root: string, onProgress?: (done: number, total: number) => void,
  expectedIdentity?: string): Promise<ScanResult> {
  const job = new LibraryUpdate(db, root, expectedIdentity, status => {
    if (status.progress) onProgress?.(status.progress.done - status.progress.failed, status.progress.stage === 'discover' ? 0 : status.progress.total)
  })
  await job.start()
  return job.result()
}
