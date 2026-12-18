import type { OpenCatalog } from './catalogs'
import type { WaveformPreparationStatus } from '../shared/waveform'
import { beginCatalogScan, readCatalogScan, saveCatalogScan, catalogScanPage, advanceCatalogScan } from './catalogScan'
import { catalogOnline } from './indexer'
import { prepareWaveform } from './peaks'

const SCAN_KEY = 'waveform-scan'

// Progress belongs to the local catalog; PCM overviews remain in the existing persistent cache.
export class WaveformPreparation {
  private controller?: AbortController
  private task?: Promise<WaveformPreparationStatus>
  private timer?: ReturnType<typeof setTimeout>
  private lastNotification = 0
  private state: WaveformPreparationStatus

  constructor(private catalog: OpenCatalog, private notify: (status: WaveformPreparationStatus) => void) {
    const db = catalog.db
    db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
    const source = JSON.stringify([catalog.source.folder, catalog.source.cacheIdentity ?? catalog.source.identity])
    const previous = db.prepare('SELECT value FROM settings WHERE key=?').get('waveform-source')?.value
    // A relocated library needs a new pass because waveform cache keys include the source paths.
    if (previous !== source) {
      db.prepare('DELETE FROM settings WHERE key=?').run(SCAN_KEY)
      db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run('waveform-source', source)
    }
    const scan = readCatalogScan(db, SCAN_KEY)
    this.state = { library: catalog.source.folder, phase: 'idle', scan,
      message: scan ? scan.complete ? 'Previous waveform pass complete.' : 'Saved preparation ready to resume.' : 'Ready to prepare library waveforms.' }
  }

  status(): WaveformPreparationStatus { return this.state }

  private update(patch: Partial<WaveformPreparationStatus>, immediate = false): void {
    this.state = { ...this.state, ...patch }
    if (immediate || Date.now() - this.lastNotification >= 150) {
      clearTimeout(this.timer); this.timer = undefined
      this.lastNotification = Date.now(); this.notify(this.state)
    } else if (!this.timer) {
      this.timer = setTimeout(() => { this.timer = undefined; this.update({}, true) }, 150)
    }
  }

  start(): Promise<WaveformPreparationStatus> {
    if (this.task) return Promise.reject(new Error('Waveform preparation is already running.'))
    const controller = new AbortController(); this.controller = controller
    this.task = this.run(controller.signal).finally(() => { this.task = undefined; this.controller = undefined })
    return this.task
  }

  async stop(): Promise<WaveformPreparationStatus> {
    if (this.controller) {
      this.update({ phase: 'stopping', message: 'Stopping after the last saved file…' }, true)
      this.controller.abort()
      await this.task?.catch(() => {})
    }
    return this.state
  }

  private async run(signal: AbortSignal): Promise<WaveformPreparationStatus> {
    this.update({ phase: 'running', currentFile: undefined, message: 'Checking the library…' }, true)
    try {
      if (!await catalogOnline(this.catalog.source)) throw new Error('Connect the library drive first.')
      signal.throwIfAborted()
      const db = this.catalog.db
      let scan = beginCatalogScan(db, db, SCAN_KEY)
      this.update({ scan, message: 'Preparing waveforms. Playback and Pro Tools take priority.' }, true)
      const file = db.prepare('SELECT path FROM sounds WHERE id=?')
      while (!signal.aborted) {
        if (!await catalogOnline(this.catalog.source)) throw new Error('The library drive was disconnected. Progress is saved.')
        signal.throwIfAborted()
        const ids = catalogScanPage(db, scan)
        if (!ids.length) {
          scan = { ...scan, complete: true, total: scan.done }; saveCatalogScan(db, scan, SCAN_KEY)
          this.update({ scan }); break
        }
        for (const id of ids) {
          signal.throwIfAborted()
          const row = file.get(id) as { path: string }
          this.update({ currentFile: row.path })
          let reused = false, failure: string | undefined
          try { reused = await prepareWaveform(row.path, signal) === 'reused' }
          catch (error) {
            if (signal.aborted) throw error
            const code = (error as NodeJS.ErrnoException).code
            // Stop on storage/system failures; an unreadable audio file may be skipped and retried next pass.
            if (code && code !== 'ENOENT') throw error
            failure = `${row.path}: ${error instanceof Error ? error.message : String(error)}`
          }
          signal.throwIfAborted()
          scan = advanceCatalogScan(db, scan, id, reused, failure, SCAN_KEY)
          this.update({ scan })
          await new Promise<void>(resolve => setImmediate(resolve))
        }
      }
      this.update({ phase: 'idle', currentFile: undefined,
        message: signal.aborted ? 'Preparation stopped. Resume continues after the last completed file.' : 'Waveform preparation complete.' }, true)
      return this.state
    } catch (error) {
      this.update({ phase: 'idle', currentFile: undefined, message: signal.aborted
        ? 'Preparation stopped. Resume continues after the last completed file.'
        : `Preparation stopped: ${error instanceof Error ? error.message : String(error)}` }, true)
      if (!signal.aborted) throw error
      return this.state
    }
  }
}
