import { randomUUID } from 'node:crypto'
import { lstat, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { OpenCatalog } from './catalogs'
import { catalogOnline } from './indexer'
import { getSoundByPath, invalidateSearchCache } from './db'
import { audioFileKey } from './audioSource'
import {
  duplicateSource,
  exactAudio,
  identicalAudio,
  type DuplicateSource,
  type ExactAudio
} from './duplicateAudio'
import { duplicateWaveformKeys, forgetDuplicateWaveforms } from './peaks'
import { openSimilarityIndex } from './similarityCore'
import { similarityCachePath } from './similarityCache'
import {
  beginCatalogScan,
  readCatalogScan,
  saveCatalogScan,
  catalogScanPage,
  advanceCatalogScan,
  extendCatalogScan
} from './catalogScan'
import type {
  DuplicateStatus,
  DuplicateGroups,
  DuplicateMembers,
  DuplicateTrashRequest,
  DuplicateTrashPlan,
  DuplicateTrashResult
} from '../shared/duplicates'

const SCAN = 'duplicate-scan-v1'
const ELIGIBLE = `FROM duplicate_index.duplicate_audio d JOIN sounds s ON s.id=d.id AND s.path=d.path
  WHERE coalesce(s.missing,0)=0 AND NOT EXISTS(SELECT 1 FROM sound_members m WHERE m.path=s.path)`
type Cached = ExactAudio & { id: number; path: string; stamp: string }
type Journal = { id: number; path: string; rows: { id: number; path: string }[]; keys: string[] }
type Planned = { source: DuplicateSource; keeper: DuplicateSource }

export class DuplicateFinder {
  readonly session = randomUUID()
  private controller?: AbortController
  private scanning?: Promise<DuplicateStatus>
  private trashing?: Promise<DuplicateTrashResult>
  private trashController?: AbortController
  private closed = false
  private closing?: Promise<void>
  private index: DatabaseSync
  private state: DuplicateStatus
  constructor(
    private catalog: OpenCatalog,
    private bin: string,
    private similarityPath: string,
    private notify: (status: DuplicateStatus) => void,
    private trashItem: (path: string) => Promise<void>
  ) {
    this.index = new DatabaseSync(catalog.filename + '.duplicates')
    let attached = false
    try {
      this.index
        .exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA cache_size=-8192; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS duplicate_audio(id INTEGER PRIMARY KEY,path TEXT NOT NULL,stamp TEXT NOT NULL,
      key TEXT NOT NULL,sampleRate INTEGER NOT NULL,channels INTEGER NOT NULL,frames INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS duplicate_audio_key ON duplicate_audio(key);`)
      catalog.db.exec(
        'CREATE TABLE IF NOT EXISTS duplicate_trash(id INTEGER PRIMARY KEY,record TEXT NOT NULL)'
      )
      catalog.db
        .prepare('ATTACH DATABASE ? AS duplicate_index')
        .run(catalog.filename + '.duplicates')
      attached = true
      const source = JSON.stringify([catalog.source.folder, catalog.source.identity])
      if (
        this.index.prepare("SELECT value FROM settings WHERE key='duplicate-source'").get()
          ?.value !== source
      ) {
        this.index.exec('DELETE FROM duplicate_audio')
        this.index.prepare('DELETE FROM settings WHERE key=?').run(SCAN)
        this.index
          .prepare("INSERT OR REPLACE INTO settings VALUES('duplicate-source',?)")
          .run(source)
      }
      this.state = {
        library: catalog.source.folder,
        session: this.session,
        phase: 'idle',
        scan: readCatalogScan(this.index, SCAN),
        message: 'Ready to compare complete decoded audio.'
      }
    } catch (error) {
      try {
        if (attached) catalog.db.exec('DETACH DATABASE duplicate_index')
      } finally {
        this.index.close()
      }
      throw error
    }
  }
  status(): DuplicateStatus {
    return this.state
  }
  private report(patch: Partial<DuplicateStatus>): void {
    this.state = { ...this.state, ...patch }
    if (!this.closed) this.notify(this.state)
  }
  private ready(): void {
    if (this.closed) throw new Error('The local library changed.')
  }
  start(): Promise<DuplicateStatus> {
    this.ready()
    if (this.scanning || this.trashing) throw new Error('Wait for the current duplicate operation.')
    const controller = new AbortController()
    this.controller = controller
    const task = this.scan(controller.signal).finally(() => {
      this.controller = undefined
      this.scanning = undefined
    })
    this.scanning = task
    return task
  }
  async stop(): Promise<void> {
    if (this.scanning) {
      this.report({ phase: 'stopping', message: 'Stopping and saving the completed prefix…' })
      this.controller?.abort()
    }
    await this.scanning?.catch(() => {})
  }
  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    this.trashController?.abort()
    this.closing = (async () => {
      try {
        await this.stop()
        await this.trashing
      } finally {
        try {
          this.catalog.db.exec('DETACH DATABASE duplicate_index')
        } finally {
          this.index.close()
        }
      }
    })()
    return this.closing
  }
  private async scan(signal: AbortSignal): Promise<DuplicateStatus> {
    this.report({ phase: 'scan', message: 'Preparing full audio comparison…' })
    try {
      await this.recover()
      if (!(await catalogOnline(this.catalog.source)))
        throw new Error('Connect the original library drive first.')
      let scan = beginCatalogScan(this.index, this.catalog.db, SCAN)
      scan = extendCatalogScan(this.catalog.db, scan)
      saveCatalogScan(this.index, scan, SCAN)
      this.report({ scan })
      while (!signal.aborted) {
        const ids = catalogScanPage(this.catalog.db, scan)
        if (!ids.length) {
          scan = { ...scan, complete: true, total: scan.done }
          saveCatalogScan(this.index, scan, SCAN)
          break
        }
        for (const id of ids) {
          signal.throwIfAborted()
          let reused = false,
            failure: string | undefined
          try {
            const source = await duplicateSource(this.catalog, id)
            this.report({
              currentFile: source.path,
              message: 'Comparing all decoded samples; metadata is ignored.'
            })
            const previous = this.index
              .prepare('SELECT stamp FROM duplicate_audio WHERE id=?')
              .get(id)
            if (previous?.stamp === source.stamp) reused = true
            else {
              const audio = await exactAudio(this.bin, source, signal)
              if ((await duplicateSource(this.catalog, id)).stamp !== source.stamp)
                throw new Error('Audio changed during comparison.')
              this.index
                .prepare('INSERT OR REPLACE INTO duplicate_audio VALUES(?,?,?,?,?,?,?)')
                .run(
                  id,
                  source.path,
                  source.stamp,
                  audio.key,
                  audio.sampleRate,
                  audio.channels,
                  audio.frames
                )
            }
          } catch (error) {
            if (signal.aborted) throw error
            if (!(await catalogOnline(this.catalog.source)))
              throw new Error('Library disconnected. Resume after reconnecting it.')
            failure = `${this.catalog.db.prepare('SELECT path FROM sounds WHERE id=?').get(id)?.path ?? id}: ${error instanceof Error ? error.message : String(error)}`
            this.index.prepare('DELETE FROM duplicate_audio WHERE id=?').run(id)
          }
          scan = advanceCatalogScan(this.index, scan, id, reused, failure, SCAN)
          this.report({ scan })
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }
      this.report({
        phase: 'idle',
        currentFile: undefined,
        scan,
        message: scan.complete
          ? 'Full audio comparison complete.'
          : 'Scan paused. Resume continues after the last completed sound.'
      })
    } catch (error) {
      this.report({
        phase: 'idle',
        currentFile: undefined,
        message: signal.aborted ? 'Scan paused. Completed comparisons are saved.' : String(error)
      })
      if (!signal.aborted) throw error
    }
    return this.state
  }
  groups(offset = 0, limit = 10): DuplicateGroups {
    this.ready()
    this.pageBounds(offset, limit, 20)
    const query = `SELECT d.key,count(*) AS count,d.channels,d.sampleRate,d.frames ${ELIGIBLE} GROUP BY d.key HAVING count(*)>1`
    const total = Number(this.catalog.db.prepare(`SELECT count(*) AS n FROM (${query})`).get()?.n)
    return {
      groups: this.catalog.db
        .prepare(`${query} ORDER BY d.key LIMIT ? OFFSET ?`)
        .all(limit, offset) as unknown as DuplicateGroups['groups'],
      total,
      offset
    }
  }
  async members(key: string, offset = 0, limit = 20): Promise<DuplicateMembers> {
    this.ready()
    this.pageBounds(offset, limit, 100)
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))
      throw new Error('Invalid duplicate group.')
    const rows = this.catalog.db
      .prepare(
        `SELECT d.id,d.path ${ELIGIBLE} AND d.key=? ORDER BY s.filename COLLATE NOCASE,s.id LIMIT ? OFFSET ?`
      )
      .all(key, limit, offset) as { id: number; path: string }[]
    const members: DuplicateMembers['members'] = []
    for (const entry of rows) {
      const row = getSoundByPath(this.catalog.db, entry.path)
      if (!row || row.id !== entry.id)
        throw new Error('The duplicate results changed. Refresh this page.')
      const paths = [
        entry.path,
        ...(
          this.catalog.db
            .prepare('SELECT path FROM sound_members WHERE primary_path=? ORDER BY path')
            .all(entry.path) as { path: string }[]
        ).map((member) => member.path)
      ]
      members.push({ row, paths })
    }
    return {
      members,
      total: Number(
        this.catalog.db.prepare(`SELECT count(*) AS n ${ELIGIBLE} AND d.key=?`).get(key)?.n
      ),
      offset
    }
  }
  private pageBounds(offset: number, limit: number, maximum: number): void {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > maximum
    )
      throw new Error('Invalid duplicate result page.')
  }
  trash(
    input: DuplicateTrashRequest,
    confirm: (plan: DuplicateTrashPlan, signal: AbortSignal) => Promise<boolean>
  ): Promise<DuplicateTrashResult> {
    this.ready()
    if (this.trashing) throw new Error('A Trash operation is already running.')
    if (
      !input ||
      input.session !== this.session ||
      !Array.isArray(input.ids) ||
      !input.ids.length ||
      input.ids.length > 10000 ||
      input.ids.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
      new Set(input.ids).size !== input.ids.length
    )
      throw new Error('Invalid or expired duplicate selection.')
    const task = this.moveToTrash(input.ids, confirm).finally(() => {
      this.trashing = undefined
    })
    this.trashing = task
    return task
  }
  private async plan(ids: number[]): Promise<Planned[]> {
    const selected = new Set(ids),
      cache = this.catalog.db.prepare(`SELECT d.* ${ELIGIBLE} AND d.id=?`)
    const groups = new Map<string, Cached[]>(),
      planned: Planned[] = []
    for (const id of ids) {
      const row = cache.get(id) as Cached | undefined
      if (!row)
        throw new Error('A selected file is no longer a verified duplicate. Run the scan again.')
      const group = groups.get(row.key) ?? []
      group.push(row)
      groups.set(row.key, group)
    }
    for (const [key, removed] of groups) {
      const candidates = this.catalog.db
        .prepare(`SELECT d.* ${ELIGIBLE} AND d.key=? ORDER BY s.id`)
        .all(key) as unknown as Cached[]
      const retained = candidates.find((row) => !selected.has(row.id))
      if (!retained)
        throw new Error('At least one complete copy of every duplicate group must be kept.')
      const keeper = await duplicateSource(this.catalog, retained.id)
      if (keeper.stamp !== retained.stamp)
        throw new Error('A retained copy changed. Run the duplicate scan again.')
      const keeperPaths = new Set(await Promise.all(keeper.paths.map((path) => realpath(path))))
      for (const cached of removed) {
        const source = await duplicateSource(this.catalog, cached.id)
        if (
          source.stamp !== cached.stamp ||
          (await Promise.all(source.paths.map((path) => realpath(path)))).some((path) =>
            keeperPaths.has(path)
          )
        )
          throw new Error(
            'A duplicate changed or shares the retained physical file. Run the scan again.'
          )
        planned.push({ source, keeper })
      }
    }
    const paths = await Promise.all(
      planned.flatMap((entry) => entry.source.paths).map((path) => realpath(path))
    )
    if (new Set(paths).size !== paths.length)
      throw new Error('Selected sounds share a physical file.')
    return planned
  }
  private async moveToTrash(
    ids: number[],
    confirm: (plan: DuplicateTrashPlan, signal: AbortSignal) => Promise<boolean>
  ): Promise<DuplicateTrashResult> {
    const controller = new AbortController(),
      signal = controller.signal
    this.trashController = controller
    const result: DuplicateTrashResult = { cancelled: false, moved: 0, movedPaths: [], failed: [] }
    try {
      await this.stop()
      await this.recover()
      signal.throwIfAborted()
      this.report({ phase: 'trash', message: 'Checking selected duplicates and retained copies…' })
      let planned = await this.plan(ids)
      const plan = {
        sounds: planned.length,
        files: planned.reduce((sum, entry) => sum + entry.source.paths.length, 0),
        paths: planned.flatMap((entry) => entry.source.paths),
        keepers: [...new Set(planned.map((entry) => entry.keeper.path))]
      }
      signal.throwIfAborted()
      if (!(await confirm(plan, signal))) {
        result.cancelled = true
        return result
      }
      // Confirmation can remain open indefinitely. Trust none of its old file state.
      planned = await this.plan(ids)
      for (const entry of planned) {
        signal.throwIfAborted()
        const { source, keeper } = entry
        this.report({
          currentFile: source.path,
          message: 'Verifying complete audio against the retained copy…'
        })
        if (
          !(await identicalAudio(this.bin, source, keeper, signal)) ||
          (await duplicateSource(this.catalog, source.id)).stamp !== source.stamp ||
          (await duplicateSource(this.catalog, keeper.id)).stamp !== keeper.stamp
        )
          throw new Error(
            'Audio changed or differs from the retained copy. Nothing further was moved.'
          )
        signal.throwIfAborted()
        const record: Journal = {
          id: source.id,
          path: source.path,
          rows: source.paths.map((path) => ({
            path,
            id: Number(this.catalog.db.prepare('SELECT id FROM sounds WHERE path=?').get(path)?.id)
          })),
          keys: duplicateWaveformKeys(source.paths, source.split)
        }
        this.catalog.db
          .prepare('INSERT INTO duplicate_trash VALUES(?,?)')
          .run(record.id, JSON.stringify(record))
        try {
          for (const [i, path] of source.paths.entries()) {
            if ((await duplicateSource(this.catalog, keeper.id)).stamp !== keeper.stamp)
              throw new Error('The retained copy changed. Nothing further was moved.')
            const info = await lstat(path, { bigint: true }),
              version = `${await realpath(path)}:${info.dev}:${audioFileKey(info)}`
            if (!info.isFile() || info.isSymbolicLink() || version !== source.versions[i])
              throw new Error('A selected source changed before Trash.')
            this.report({ currentFile: path, message: 'Sending the selected file to macOS Trash…' })
            await this.trashItem(path)
            if (
              await lstat(path).then(
                () => true,
                (error) => {
                  if (error.code === 'ENOENT') return false
                  throw error
                }
              )
            )
              throw new Error('The operating system did not confirm moving this file.')
            result.moved++
            result.movedPaths.push(path)
          }
        } finally {
          await this.recover()
        }
      }
    } catch (error) {
      if (signal.aborted && !result.moved) result.cancelled = true
      else
        result.failed.push(
          `${this.state.currentFile ?? ''}\n${signal.aborted ? 'Stopped after the last complete sound; remaining files were not moved.' : error instanceof Error ? error.message : String(error)}`.trim()
        )
    } finally {
      this.trashController = undefined
      this.report({
        phase: 'idle',
        currentFile: undefined,
        message: result.failed.length
          ? 'Stopped after an error. Review the moved files. An incomplete split set is marked unavailable; restore its moved channels from Trash and Update Library to repair it. Reopen the library if index cleanup failed.'
          : result.cancelled
            ? 'Canceled. No files were moved.'
            : 'Trash operation finished. Library and analysis indexes are updated.'
      })
    }
    return result
  }
  async recover(): Promise<void> {
    const records = this.catalog.db.prepare('SELECT record FROM duplicate_trash').all() as {
      record: string
    }[]
    if (!records.length) return
    if (!(await catalogOnline(this.catalog.source)))
      throw new Error('Reconnect the library to reconcile the interrupted Trash operation.')
    for (const raw of records) {
      const entry = JSON.parse(raw.record) as Journal,
        root = this.catalog.source.folder
      if (
        !Number.isSafeInteger(entry.id) ||
        entry.id <= 0 ||
        !Array.isArray(entry.rows) ||
        !entry.rows.length ||
        entry.rows.length > 32 ||
        !Array.isArray(entry.keys) ||
        entry.keys.some((key) => typeof key !== 'string' || !/^[a-f0-9]{40}$/.test(key)) ||
        entry.rows.some(
          (row) =>
            !Number.isSafeInteger(row.id) ||
            row.id <= 0 ||
            typeof row.path !== 'string' ||
            !isAbsolute(row.path) ||
            !relative(root, row.path) ||
            relative(root, row.path).startsWith('..' + sep) ||
            relative(root, row.path) === '..' ||
            isAbsolute(relative(root, row.path))
        ) ||
        !entry.rows.some((row) => row.id === entry.id && row.path === entry.path)
      )
        throw new Error('Invalid interrupted Trash record. No audio was modified during recovery.')
      const absent: string[] = []
      for (const row of entry.rows)
        if (
          !(await lstat(row.path).then(
            () => true,
            (error) => {
              if (error.code === 'ENOENT') return false
              throw error
            }
          ))
        )
          absent.push(row.path)
      if (absent.length) {
        // Each store commits before the durable journal is cleared. A restart
        // retries this reconciliation; recovery never moves or deletes audio.
        if (existsSync(this.similarityPath)) {
          const index = openSimilarityIndex(this.similarityPath)
          try {
            index.exec('BEGIN')
            for (const row of entry.rows)
              index.prepare('DELETE FROM signatures WHERE id=?').run(row.id)
            index.exec('COMMIT')
          } finally {
            index.close()
          }
          await unlink(similarityCachePath(this.similarityPath)).catch((error) => {
            if (error.code !== 'ENOENT') throw error
          })
        }
        this.catalog.db.exec('BEGIN')
        try {
          if (absent.length === entry.rows.length) {
            this.catalog.db
              .prepare('DELETE FROM sound_members WHERE primary_path=?')
              .run(entry.path)
            this.catalog.db.prepare('DELETE FROM sound_groups WHERE primary_path=?').run(entry.path)
            for (const row of entry.rows)
              this.catalog.db
                .prepare('DELETE FROM sounds WHERE id=? AND path=?')
                .run(row.id, row.path)
          } else {
            // A failed split move leaves a visibly unavailable group for repair.
            for (const row of entry.rows)
              this.catalog.db
                .prepare('UPDATE sounds SET missing=1 WHERE id=? AND path=?')
                .run(row.id, row.path)
          }
          this.catalog.db.exec('COMMIT')
        } catch (error) {
          this.catalog.db.exec('ROLLBACK')
          throw error
        }
        for (const row of entry.rows)
          this.index.prepare('DELETE FROM duplicate_audio WHERE id=?').run(row.id)
        invalidateSearchCache(this.catalog.db)
        forgetDuplicateWaveforms(entry.keys)
      }
      this.catalog.db.prepare('DELETE FROM duplicate_trash WHERE id=?').run(entry.id)
    }
  }
}
