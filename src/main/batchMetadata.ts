import { DatabaseSync } from 'node:sqlite'
import { access, lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { OpenCatalog } from './catalogs'
import { getSoundByPath, orderedSoundSelection } from './db'
import {
  readMetadataSnapshot,
  recoverMetadataEdits,
  metadataRenameTargets,
  saveEditableMetadata
} from './metadataEditor'
import { validateWaveMetadataEdit } from './waveMetadataWriter'
import { readCatalogMedia } from './mediaMetadata'
import { audioSourceVersion } from './audioSource'
import { editableMetadata, METADATA_FIELDS, type MetadataSnapshot } from '../shared/metadataEditing'
import {
  applyBatchOperations,
  filenameStem,
  metadataTargetNames,
  validateBatchOperations,
  type BatchOperation,
  type BatchValues,
  type BatchMetadataStatus,
  type BatchMetadataRow
} from '../shared/batchMetadata'

interface Stored {
  ordinal: number
  sound_id: number
  path: string
  filename: string
  snapshot: string | null
  before_values: string
  after_values: string
  error: string
  changed: number
  saved: number
}
const PAGE_SIZE = 100

// One private SQLite draft owns the frozen selection and its full preview. Only
// a page crosses IPC; large selections never become a second array of metadata in RAM.
export class MetadataBatch {
  private operations: BatchOperation[] = []
  private controller?: AbortController
  private running?: Promise<unknown>
  private lastReport = 0
  private previewReady = false
  private current: BatchMetadataStatus
  private closed?: BatchMetadataStatus
  private constructor(
    readonly id: string,
    readonly catalogFilename: string,
    private readonly filename: string,
    private readonly db: DatabaseSync,
    private readonly recovery: string,
    private readonly report: (status: BatchMetadataStatus) => void
  ) {
    this.current = {
      id,
      phase: 'reading',
      total: 0,
      physical: 0,
      done: 0,
      changed: 0,
      errors: 0,
      saved: 0,
      message: 'Reading selected file metadata…'
    }
  }

  static async create(
    id: string,
    catalog: OpenCatalog,
    storage: string,
    recovery: string,
    report: (status: BatchMetadataStatus) => void = () => {}
  ): Promise<MetadataBatch> {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
      throw new Error('Invalid batch identifier.')
    await mkdir(storage, { recursive: true, mode: 0o700 })
    if (!(await lstat(storage)).isDirectory()) throw new Error('Invalid batch draft directory.')
    const filename = join(await realpath(storage), id + '.sqlite')
    if (await lstat(filename).catch(() => undefined)) throw new Error('This batch already exists.')
    const db = new DatabaseSync(filename)
    try {
      db.exec(`PRAGMA synchronous=FULL;
        CREATE TABLE items(ordinal INTEGER PRIMARY KEY,sound_id INTEGER UNIQUE,path TEXT,filename TEXT,
          snapshot TEXT,before_values TEXT NOT NULL,after_values TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',
          has_error INTEGER NOT NULL DEFAULT 0,changed INTEGER NOT NULL DEFAULT 0,saved INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX changed_items ON items(changed,ordinal);
        CREATE INDEX error_items ON items(has_error,ordinal);
        CREATE INDEX batch_counts ON items(changed,has_error,saved);
        CREATE TABLE targets(path_key TEXT NOT NULL,ordinal INTEGER NOT NULL,path TEXT NOT NULL,renaming INTEGER NOT NULL,
          PRIMARY KEY(path_key,ordinal));
        CREATE TABLE plan(id INTEGER PRIMARY KEY CHECK(id=1),operations TEXT NOT NULL);
        INSERT INTO plan VALUES(1,'[]');`)
      return new MetadataBatch(id, catalog.filename, filename, db, recovery, report)
    } catch (error) {
      db.close()
      throw error
    }
  }

  private check(catalog: OpenCatalog): void {
    if (catalog.filename !== this.catalogFilename)
      throw new Error('The active library changed. Close this batch editor.')
  }
  status(): BatchMetadataStatus {
    if (this.closed) return this.closed
    return { ...this.current }
  }
  private recount(): void {
    const count = this.db
      .prepare(
        `SELECT count(*) AS total,coalesce(sum(changed),0) AS changed,
      coalesce(sum(has_error),0) AS errors,coalesce(sum(saved),0) AS saved FROM items`
      )
      .get()!
    this.current.changed = Number(count.changed)
    this.current.errors = Number(count.errors)
    this.current.saved = Number(count.saved)
  }
  private notify(force = false): void {
    if (force || Date.now() - this.lastReport >= 100) {
      this.lastReport = Date.now()
      this.report(this.status())
    }
  }
  private async job(
    phase: BatchMetadataStatus['phase'],
    action: (signal: AbortSignal) => Promise<void>
  ): Promise<BatchMetadataStatus> {
    if (this.running) throw new Error('Wait for the current batch operation.')
    const controller = (this.controller = new AbortController())
    this.current.phase = phase
    this.current.done = 0
    const task = action(controller.signal)
    this.running = task
    try {
      await task
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      this.current.phase = 'stopped'
      this.current.message = controller.signal.aborted
        ? 'Stopped. Completed sounds remain saved; remaining sounds were not changed.'
        : error instanceof Error
          ? error.message
          : String(error)
      if (!controller.signal.aborted && phase === 'reading') throw error
    } finally {
      this.running = undefined
      this.controller = undefined
      this.recount()
      this.notify(true)
    }
    return this.status()
  }
  cancel(): void {
    this.controller?.abort()
  }

  async prepare(
    catalog: OpenCatalog,
    ids: number[],
    sortBy?: string,
    sortDir?: string,
    shuffleSeed?: number,
    preserveSelectionOrder = false
  ): Promise<BatchMetadataStatus> {
    this.check(catalog)
    if (new Set(ids).size < 2)
      throw new Error('Select at least two sounds for Batch Edit Metadata.')
    this.current.total = new Set(ids).size
    return this.job('reading', async (signal) => {
      await recoverMetadataEdits(catalog, this.recovery)
      const insert = this.db
        .prepare(`INSERT INTO items(ordinal,sound_id,path,filename,snapshot,before_values,after_values,error,has_error)
        VALUES(?,?,?,?,?,?,?,?,?)`)
      this.db.exec('BEGIN')
      let ordinal = 0
      for (const row of orderedSoundSelection(catalog.db, ids, sortBy, sortDir, shuffleSeed, preserveSelectionOrder)) {
        signal.throwIfAborted()
        let snapshot: MetadataSnapshot | undefined,
          error = ''
        try {
          snapshot = await readMetadataSnapshot(catalog, row.path)
        } catch (cause) {
          error = cause instanceof Error ? cause.message : String(cause)
        }
        const cached = getSoundByPath(catalog.db, row.path)!
        const before: BatchValues = {
          ...(snapshot?.fields ?? editableMetadata(cached.metadata ?? {})),
          filename: filenameStem(snapshot?.filename ?? row.filename)
        }
        insert.run(
          ordinal++,
          row.id,
          row.path,
          snapshot?.filename ?? row.filename,
          snapshot ? JSON.stringify(snapshot) : null,
          JSON.stringify(before),
          JSON.stringify(before),
          error,
          Number(!!error)
        )
        this.current.physical += snapshot?.files ?? 1
        if (error) this.current.errors++
        this.current.done = ordinal
        if (ordinal % 128 === 0) {
          this.db.exec('COMMIT; BEGIN')
          this.notify()
          await setImmediate()
        }
      }
      this.db.exec('COMMIT')
      this.current.phase = 'ready'
      this.current.message = 'Add an operation to preview its changes. No files have been modified.'
    })
  }

  private *rows(remaining = false): Generator<Stored> {
    let after = -1
    for (;;) {
      const rows = this.db
        .prepare(
          `SELECT * FROM items WHERE ordinal>? ${remaining ? 'AND changed=1 AND saved=0' : ''}
        ORDER BY ordinal LIMIT 128`
        )
        .all(after) as unknown as Stored[]
      if (!rows.length) return
      for (const row of rows) {
        after = row.ordinal
        yield row
      }
    }
  }

  async preview(catalog: OpenCatalog, input: unknown): Promise<BatchMetadataStatus> {
    this.check(catalog)
    const operations = validateBatchOperations(input)
    if (this.status().saved)
      throw new Error(
        'Some sounds have already been saved. Close this editor before changing the operations.'
      )
    return this.job('previewing', async (signal) => {
      this.previewReady = false
      this.operations = operations
      this.current.changed = 0
      this.current.errors = 0
      this.db.prepare('UPDATE plan SET operations=? WHERE id=1').run(JSON.stringify(operations))
      this.db.exec('DELETE FROM targets; BEGIN')
      const update = this.db.prepare(
        'UPDATE items SET after_values=?,error=?,has_error=?,changed=? WHERE ordinal=?'
      )
      const addTarget = this.db.prepare('INSERT INTO targets VALUES(?,?,?,?)')
      for (const row of this.rows()) {
        signal.throwIfAborted()
        const before: BatchValues = JSON.parse(row.before_values)
        let after = before,
          error = row.snapshot ? '' : row.error
        try {
          if (!row.snapshot) throw new Error(error)
          const snapshot: MetadataSnapshot = JSON.parse(row.snapshot)
          after = applyBatchOperations(before, operations, row.ordinal)
          const names = metadataTargetNames(snapshot.filename, snapshot.members, after.filename)
          const changed = JSON.stringify(before) !== JSON.stringify(after)
          if (changed) await this.validateItem(catalog, snapshot, after, false)
          for (const [index, path] of snapshot.members.entries()) {
            const target = join(dirname(path), names[index])
            addTarget.run(
              target.normalize('NFC').toLowerCase(),
              row.ordinal,
              target,
              Number(target !== path)
            )
          }
        } catch (cause) {
          error = cause instanceof Error ? cause.message : String(cause)
        }
        update.run(
          JSON.stringify(after),
          error,
          Number(!!error),
          Number(JSON.stringify(before) !== JSON.stringify(after)),
          row.ordinal
        )
        if (error) this.current.errors++
        if (JSON.stringify(before) !== JSON.stringify(after)) this.current.changed++
        this.current.done++
        if (this.current.done % 128 === 0) {
          this.db.exec('COMMIT; BEGIN')
          this.notify()
          await setImmediate()
        }
      }
      this.db
        .exec(`UPDATE items SET error='Two selected sounds would use the same filename.',has_error=1
        WHERE ordinal IN(SELECT ordinal FROM targets WHERE path_key IN
          (SELECT path_key FROM targets GROUP BY path_key HAVING count(*)>1 AND sum(renaming)>0)); COMMIT`)
      this.current.phase = 'ready'
      this.previewReady = true
      this.current.message = 'Preview only. Save is enabled only when all errors are resolved.'
    })
  }

  private async validateItem(
    catalog: OpenCatalog,
    snapshot: MetadataSnapshot,
    after: BatchValues,
    fresh: boolean
  ): Promise<void> {
    if (fresh) {
      const current = await readMetadataSnapshot(catalog, snapshot.path)
      if (current.version !== snapshot.version)
        throw new Error('File changed since the preview. Close and reopen Batch Edit Metadata.')
    }
    if ((await audioSourceVersion(snapshot.path)) !== snapshot.version)
      throw new Error('File changed since the preview. Close and reopen Batch Edit Metadata.')
    await metadataRenameTargets(catalog, snapshot, after.filename)
    for (const path of snapshot.members) {
      await access(path, constants.W_OK)
      await access(dirname(path), constants.W_OK)
      if (((await lstat(path)).mode & 0o222) === 0) throw new Error('This audio file is read-only.')
    }
    const changed = METADATA_FIELDS.filter((field) => after[field] !== snapshot.fields[field])
    if (changed.length)
      for (const path of snapshot.members) {
        const member = await readMetadataSnapshotForMember(path)
        for (const field of changed) member[field] = after[field]
        await validateWaveMetadataEdit(path, member)
      }
  }

  page(
    offset = 0,
    filter: 'all' | 'changed' | 'errors' = 'all'
  ): { rows: BatchMetadataRow[]; count: number; status: BatchMetadataStatus } {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid preview page.')
    const where =
      filter === 'changed' ? 'WHERE changed=1' : filter === 'errors' ? 'WHERE has_error=1' : ''
    const count = Number(this.db.prepare(`SELECT count(*) AS n FROM items ${where}`).get()!.n)
    const rows = this.db
      .prepare(`SELECT * FROM items ${where} ORDER BY ordinal LIMIT ? OFFSET ?`)
      .all(PAGE_SIZE, offset) as unknown as Stored[]
    return {
      rows: rows.map((row) => {
        const after: BatchValues = JSON.parse(row.after_values)
        let members: BatchMetadataRow['members']
        try {
          const snapshot: MetadataSnapshot = JSON.parse(row.snapshot!)
          const names = metadataTargetNames(snapshot.filename, snapshot.members, after.filename)
          members = snapshot.members.map((path, index) => ({
            before: path,
            after: join(dirname(path), names[index])
          }))
        } catch {
          /* The row's validation error explains invalid target names. */
        }
        return {
          ordinal: row.ordinal,
          path: row.path,
          filename: row.filename,
          before: JSON.parse(row.before_values),
          after,
          changed: !!row.changed,
          error: row.error,
          saved: !!row.saved,
          members
        }
      }),
      count,
      status: this.status()
    }
  }

  async save(
    catalog: OpenCatalog,
    onSaved: (
      oldPath: string,
      row: NonNullable<ReturnType<typeof getSoundByPath>>
    ) => void = () => {}
  ): Promise<BatchMetadataStatus> {
    this.check(catalog)
    if (
      !this.previewReady ||
      this.status().errors ||
      !this.status().changed ||
      !this.operations.length
    )
      throw new Error('Complete the preview and resolve every error before saving.')
    return this.job('saving', async (signal) => {
      this.current.message = 'Checking every pending file before writing…'
      this.notify(true)
      let invalid = false
      for (const row of this.rows(true)) {
        signal.throwIfAborted()
        try {
          await this.validateItem(
            catalog,
            JSON.parse(row.snapshot!),
            JSON.parse(row.after_values),
            true
          )
        } catch (cause) {
          invalid = true
          this.db
            .prepare('UPDATE items SET error=?,has_error=1 WHERE ordinal=?')
            .run(cause instanceof Error ? cause.message : String(cause), row.ordinal)
          this.current.errors++
        }
        this.current.done++
        this.notify()
      }
      if (invalid) {
        this.current.phase = 'ready'
        this.current.message = 'Preflight failed. No pending file was modified.'
        return
      }
      this.current.done = this.status().saved
      for (const row of this.rows(true)) {
        signal.throwIfAborted()
        this.current.message = `Saving ${row.filename}… Stop waits for the current sound to finish.`
        this.notify(true)
        const after: BatchValues = JSON.parse(row.after_values)
        try {
          const snapshot: MetadataSnapshot = JSON.parse(row.snapshot!)
          const saved = await saveEditableMetadata(catalog, this.recovery, {
            path: snapshot.path,
            version: snapshot.version,
            fields: after,
            filenameStem: after.filename
          })
          this.db.prepare('UPDATE items SET saved=1 WHERE ordinal=?').run(row.ordinal)
          this.current.saved++
          onSaved(row.path, saved)
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause)
          this.db
            .prepare('UPDATE items SET error=?,has_error=1 WHERE ordinal=?')
            .run(message, row.ordinal)
          this.current.errors++
          throw new Error(
            `Stopped at ${row.filename}: ${message}. Completed sounds remain saved; later sounds were not changed.`
          )
        }
        this.current.done++
        this.notify(true)
      }
      this.current.phase = 'complete'
      this.current.message = 'All previewed changes have been saved.'
    })
  }

  async close(): Promise<BatchMetadataStatus> {
    if (this.closed) return this.closed
    this.cancel()
    await this.running?.catch(() => {})
    const status = this.status()
    const keep = status.saved > 0 && this.current.phase !== 'complete'
    this.db.close()
    this.closed = status
    if (keep) console.warn('Partial metadata batch report retained:', this.filename)
    else await rm(this.filename, { force: true })
    return status
  }
}

async function readMetadataSnapshotForMember(
  path: string
): Promise<ReturnType<typeof editableMetadata>> {
  const info = await lstat(path)
  return editableMetadata((await readCatalogMedia(path, info.size)).metadata)
}
