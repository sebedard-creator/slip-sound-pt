import { randomUUID } from 'node:crypto'
import { lstat, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { OpenCatalog } from './catalogs'
import { catalogOnline } from './indexer'
import { getSoundByPath, invalidateSearchCache } from './db'
import { audioFileKey } from './audioSource'
import { MAX_DUPLICATE_PAGE_SIZE, MAX_DUPLICATE_SELECTION } from '../shared/duplicates'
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
  DuplicateTrashResult,
  DuplicateDefaults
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
  private selecting?: Promise<DuplicateDefaults>
  private selectionController?: AbortController
  private modifiedDates = new Map<number, { path: string; ns: bigint; modifiedAt: number }>()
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
      CREATE TABLE IF NOT EXISTS duplicate_dates(id INTEGER PRIMARY KEY,stamp TEXT NOT NULL,modified_ns TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS duplicate_audio_key ON duplicate_audio(key);`)
      catalog.db.exec(
        'CREATE TABLE IF NOT EXISTS duplicate_trash(id INTEGER PRIMARY KEY,record TEXT NOT NULL)'
      )
      catalog.db
        .prepare('ATTACH DATABASE ? AS duplicate_index')
        .run(catalog.filename + '.duplicates')
      attached = true
      const source = JSON.stringify([catalog.source.folder, catalog.source.cacheIdentity ?? catalog.source.identity])
      if (
        this.index.prepare("SELECT value FROM settings WHERE key='duplicate-source'").get()
          ?.value !== source
      ) {
        this.index.exec('DELETE FROM duplicate_audio')
        this.index.exec('DELETE FROM duplicate_dates')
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
    if (this.scanning || this.trashing || this.selecting)
      throw new Error('Wait for the current duplicate operation.')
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
    if (this.selecting) {
      this.report({ phase: 'stopping', message: 'Stopping default selection. No files are moved…' })
      this.selectionController?.abort()
    }
    await this.scanning?.catch(() => {})
    await this.selecting?.catch(() => {})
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
            this.cacheDate(id, source.stamp, source.modifiedNs)
          } catch (error) {
            if (signal.aborted) throw error
            if (!(await catalogOnline(this.catalog.source)))
              throw new Error('Library disconnected. Resume after reconnecting it.')
            failure = `${this.catalog.db.prepare('SELECT path FROM sounds WHERE id=?').get(id)?.path ?? id}: ${error instanceof Error ? error.message : String(error)}`
            this.index.prepare('DELETE FROM duplicate_audio WHERE id=?').run(id)
            this.index.prepare('DELETE FROM duplicate_dates WHERE id=?').run(id)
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
    this.pageBounds(offset, limit, MAX_DUPLICATE_PAGE_SIZE)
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
    this.pageBounds(offset, limit, MAX_DUPLICATE_PAGE_SIZE)
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))
      throw new Error('Invalid duplicate group.')
    const ordered = this.catalog.db
      .prepare(`SELECT d.id,d.path ${ELIGIBLE} AND d.key=? ORDER BY s.filename COLLATE NOCASE,s.id`)
      .all(key) as { id: number; path: string }[]
    ordered.sort((a, b) => {
      const left = this.modifiedDates.get(a.id),
        right = this.modifiedDates.get(b.id)
      const leftNs = left?.path === a.path ? left.ns : undefined
      const rightNs = right?.path === b.path ? right.ns : undefined
      if (leftNs === undefined) return rightNs === undefined ? 0 : 1
      if (rightNs === undefined) return -1
      return leftNs > rightNs ? -1 : leftNs < rightNs ? 1 : 0
    })
    const rows = ordered.slice(offset, offset + limit)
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
      const modified = this.modifiedDates.get(entry.id)
      members.push({
        row,
        paths,
        modifiedAt: modified?.path === entry.path ? modified.modifiedAt : undefined
      })
    }
    return {
      members,
      total: ordered.length,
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

  private cacheDate(id: number, stamp: string, modifiedNs: bigint): void {
    this.index
      .prepare(
        `INSERT INTO duplicate_dates VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp,modified_ns=excluded.modified_ns
      WHERE duplicate_dates.stamp<>excluded.stamp OR duplicate_dates.modified_ns<>excluded.modified_ns`
      )
      .run(id, stamp, modifiedNs.toString())
  }

  defaults(refreshDates = false): Promise<DuplicateDefaults> {
    this.ready()
    if (typeof refreshDates !== 'boolean') throw new Error('Invalid duplicate date refresh.')
    if (this.selecting) return this.selecting
    if (this.scanning || this.trashing) throw new Error('Wait for the current duplicate operation.')
    const controller = new AbortController()
    this.selectionController = controller
    const task = this.prepareDefaults(controller.signal, refreshDates).finally(() => {
      this.selectionController = undefined
      this.selecting = undefined
    })
    this.selecting = task
    return task
  }

  private async prepareDefaults(
    signal: AbortSignal,
    refreshDates: boolean
  ): Promise<DuplicateDefaults> {
    const result: DuplicateDefaults = {
      session: this.session,
      selected: [],
      keepers: [],
      skippedGroups: 0,
      limited: false,
      cancelled: false
    }
    const rows = this.catalog.db
      .prepare(
        `SELECT d.id,d.path,d.key,d.stamp,
          (SELECT modified_ns FROM duplicate_index.duplicate_dates dt WHERE dt.id=d.id AND dt.stamp=d.stamp) AS savedDate ${ELIGIBLE}
      AND d.key IN (SELECT d.key ${ELIGIBLE} GROUP BY d.key HAVING count(*)>1)
      ORDER BY d.key,s.filename COLLATE NOCASE,s.id`
      )
      .all() as { id: number; path: string; key: string; stamp: string; savedDate: string | null }[]
    const members = this.catalog.db.prepare(
      'SELECT path FROM sound_members WHERE primary_path=? ORDER BY path'
    )
    const failed = new Set<string>()
    this.modifiedDates.clear()
    let next = 0,
      done = 0,
      last = 0
    this.report({
      phase: 'review',
      selection: { done, total: rows.length },
      message: refreshDates
        ? 'Refreshing file modification dates…'
        : 'Preparing newest-copy selection from cached dates…'
    })
    try {
      const workers = await Promise.allSettled(
        Array.from({ length: Math.min(4, rows.length) }, async () => {
          while (next < rows.length) {
            signal.throwIfAborted()
            const row = rows[next++]
            try {
              const cached =
                !refreshDates &&
                typeof row.savedDate === 'string' &&
                /^-?\d{1,32}$/.test(row.savedDate)
              const paths = cached
                ? []
                : [
                    row.path,
                    ...(members.all(row.path) as { path: string }[]).map((member) => member.path)
                  ]
              let newest: bigint | undefined = cached ? BigInt(row.savedDate!) : undefined
              for (const path of paths) {
                signal.throwIfAborted()
                const within = relative(this.catalog.source.folder, path)
                if (
                  !within ||
                  within === '..' ||
                  within.startsWith('..' + sep) ||
                  isAbsolute(within)
                )
                  throw new Error('File is outside this library.')
                const info = await lstat(path, { bigint: true })
                if (!info.isFile() || info.isSymbolicLink())
                  throw new Error('File date unavailable.')
                if (newest === undefined || info.mtimeNs > newest) newest = info.mtimeNs
              }
              signal.throwIfAborted()
              const modifiedAt = Number(newest) / 1000000
              if (newest === undefined || !Number.isFinite(modifiedAt))
                throw new Error('File date unavailable.')
              this.modifiedDates.set(row.id, { path: row.path, ns: newest, modifiedAt })
              if (!cached) this.cacheDate(row.id, row.stamp, newest)
            } catch (error) {
              if (signal.aborted) throw error
              failed.add(row.key)
              this.index.prepare('DELETE FROM duplicate_dates WHERE id=?').run(row.id)
            }
            done++
            if (done % 128 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
            if (Date.now() - last >= 150) {
              last = Date.now()
              this.report({
                selection: { done, total: rows.length },
                message:
                  'Preparing newest-copy selection ' +
                  done.toLocaleString() +
                  '/' +
                  rows.length.toLocaleString() +
                  '…'
              })
            }
          }
        })
      )
      signal.throwIfAborted()
      const rejected = workers.find(
        (worker): worker is PromiseRejectedResult => worker.status === 'rejected'
      )
      if (rejected) throw rejected.reason
      // SQL gives a stable filename/ID tie-breaker; only a strictly newer date replaces the keeper.
      const groups = new Map<string, typeof rows>()
      for (const row of rows) {
        const group = groups.get(row.key) ?? []
        group.push(row)
        groups.set(row.key, group)
      }
      for (const [key, copies] of groups) {
        signal.throwIfAborted()
        if (failed.has(key)) {
          result.skippedGroups++
          continue
        }
        let keeper = copies[0]
        for (const copy of copies)
          if (this.modifiedDates.get(copy.id)!.ns > this.modifiedDates.get(keeper.id)!.ns)
            keeper = copy
        result.keepers.push({
          id: keeper.id,
          group: key,
          modifiedAt: this.modifiedDates.get(keeper.id)!.modifiedAt
        })
        for (const copy of copies) {
          if (copy.id === keeper.id) continue
          if (result.selected.length >= MAX_DUPLICATE_SELECTION) {
            result.limited = true
            continue
          }
          result.selected.push({ id: copy.id, group: key })
        }
      }
      this.report({
        phase: 'idle',
        selection: { done, total: rows.length },
        message:
          'Newest copies kept by default. Review the selected extra copies before sending to Trash.'
      })
      return result
    } catch (error) {
      this.report({
        phase: 'idle',
        selection: undefined,
        message: signal.aborted
          ? 'Default selection stopped. No files were moved.'
          : 'Default selection could not be prepared.'
      })
      if (signal.aborted) return { ...result, selected: [], keepers: [], cancelled: true }
      throw error
    }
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
      input.ids.length > MAX_DUPLICATE_SELECTION ||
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
  cancelTrash(): void {
    if (!this.trashController || this.trashController.signal.aborted) return
    this.trashController.abort()
    this.report({ message: 'Stopping after the current complete sound…' })
  }

  private async plan(
    ids: number[],
    signal: AbortSignal,
    stage: 'prepare' | 'recheck'
  ): Promise<Planned[]> {
    const label =
      stage === 'prepare'
        ? 'Preparing selected sounds'
        : 'Rechecking selected sounds after confirmation'
    this.report({
      phase: 'trash',
      currentFile: undefined,
      trashProgress: { stage, done: 0, total: ids.length },
      message: label + '…'
    })
    const selected = new Set(ids),
      cache = this.catalog.db.prepare(`SELECT d.* ${ELIGIBLE} AND d.id=?`)
    const groups = new Map<string, Cached[]>(),
      planned: Planned[] = []
    for (const [position, id] of ids.entries()) {
      signal.throwIfAborted()
      if (position % 128 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
      const row = cache.get(id) as Cached | undefined
      if (!row)
        throw new Error('A selected file is no longer a verified duplicate. Run the scan again.')
      const group = groups.get(row.key) ?? []
      group.push(row)
      groups.set(row.key, group)
    }
    let done = 0,
      last = 0
    for (const [key, removed] of groups) {
      signal.throwIfAborted()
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
        signal.throwIfAborted()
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
        done++
        if (done === ids.length || Date.now() - last >= 100) {
          last = Date.now()
          this.report({
            currentFile: source.path,
            trashProgress: { stage, done, total: ids.length },
            message: label + ' ' + done.toLocaleString() + '/' + ids.length.toLocaleString() + '…'
          })
        }
      }
    }
    const pendingPaths = planned.flatMap((entry) => entry.source.paths),
      paths: string[] = []
    for (let offset = 0; offset < pendingPaths.length; offset += 64) {
      signal.throwIfAborted()
      this.report({
        trashProgress: { stage, done: offset, total: pendingPaths.length },
        message:
          'Checking selected file locations ' +
          offset.toLocaleString() +
          '/' +
          pendingPaths.length.toLocaleString() +
          '…'
      })
      paths.push(
        ...(await Promise.all(
          pendingPaths.slice(offset, offset + 64).map((path) => realpath(path))
        ))
      )
    }
    signal.throwIfAborted()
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
    const result: DuplicateTrashResult = {
      cancelled: false,
      moved: 0,
      movedPaths: [],
      movedIds: [],
      failed: []
    }
    try {
      await this.stop()
      await this.recover()
      signal.throwIfAborted()
      this.report({ phase: 'trash', message: 'Checking selected duplicates and retained copies…' })
      let planned = await this.plan(ids, signal, 'prepare')
      const plan = {
        sounds: planned.length,
        files: planned.reduce((sum, entry) => sum + entry.source.paths.length, 0),
        paths: planned.flatMap((entry) => entry.source.paths),
        keepers: [...new Set(planned.map((entry) => entry.keeper.path))]
      }
      signal.throwIfAborted()
      this.report({
        trashProgress: { stage: 'confirm', done: 0, total: ids.length },
        currentFile: undefined,
        message: 'Waiting for confirmation. No files have been moved.'
      })
      if (!(await confirm(plan, signal))) {
        result.cancelled = true
        return result
      }
      // Confirmation can remain open indefinitely. Trust none of its old file state.
      planned = await this.plan(ids, signal, 'recheck')
      let completedSounds = 0
      for (const entry of planned) {
        signal.throwIfAborted()
        const { source, keeper } = entry
        this.report({
          currentFile: source.path,
          trashProgress: { stage: 'verify', done: completedSounds, total: planned.length },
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
        const movedBefore = result.moved
        try {
          for (const [i, path] of source.paths.entries()) {
            if ((await duplicateSource(this.catalog, keeper.id)).stamp !== keeper.stamp)
              throw new Error('The retained copy changed. Nothing further was moved.')
            const info = await lstat(path, { bigint: true }),
              version = `${await realpath(path)}:${info.dev}:${audioFileKey(info)}`
            if (!info.isFile() || info.isSymbolicLink() || version !== source.versions[i])
              throw new Error('A selected source changed before Trash.')
            this.report({
              currentFile: path,
              trashProgress: { stage: 'move', done: completedSounds, total: planned.length },
              message: 'Sending the selected file to macOS Trash…'
            })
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
          if (result.moved > movedBefore) result.movedIds!.push(source.id)
          await this.recover()
        }
        completedSounds++
        this.report({
          trashProgress: { stage: 'move', done: completedSounds, total: planned.length }
        })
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
        trashProgress: undefined,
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
        for (const row of entry.rows) {
          this.index.prepare('DELETE FROM duplicate_audio WHERE id=?').run(row.id)
          this.index.prepare('DELETE FROM duplicate_dates WHERE id=?').run(row.id)
        }
        invalidateSearchCache(this.catalog.db)
        forgetDuplicateWaveforms(entry.keys)
      }
      this.catalog.db.prepare('DELETE FROM duplicate_trash WHERE id=?').run(entry.id)
    }
  }
}
