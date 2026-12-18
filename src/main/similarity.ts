import { fork, type ChildProcess, type ForkOptions, type SpawnOptions } from 'node:child_process'
import { join } from 'node:path'
import { prepareSimilarityModel, similarityModelReady, similarityModelBytes } from './similarityModel'
import { clapTextQuery } from '../shared/clapText'
import { similarityIndexPath } from './similarityCache'
import { similarityPageRequest } from './similarityResults'
import { similarityRegionRequest, type SimilarityRegionRequest } from '../shared/similarity'
import type { OpenCatalog } from './catalogs'
import type { SimilaritySearch, SimilarityStatus, SimilarityReferenceStatus, SimilarityPageRequest, SimilarityResultPage } from '../shared/similarity'

export class SimilarityLab {
  private worker?: ChildProcess
  private workerExit?: Promise<number>
  private closing?: Promise<void>
  private nextId = 0
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private download?: AbortController
  private busy = false
  private version = 0
  private priority = 0
  private closed = false
  private manualStops = 0
  private queryVersion = 0
  private kind?: string
  private scanning?: Promise<SimilarityStatus>
  private searching?: Promise<SimilaritySearch>
  private statusReaders = 0
  private ready = false
  private textReady = false
  private state: SimilarityStatus = { phase: 'idle', modelReady: false, indexed: 0, done: 0, total: 0, reused: 0, failed: 0, message: 'Download the local model to begin.' }
  private modelPath: string
  constructor(private catalog: OpenCatalog, root: string, private ffmpeg: string,
    private notify: (status: SimilarityStatus) => void, private notifyLoading: (message: string) => void = () => {}) {
    this.modelPath = join(root, 'model')
    this.indexPath = similarityIndexPath(root, catalog.filename)
  }
  private indexPath: string
  private update(patch: Partial<SimilarityStatus>): void {
    this.state = { ...this.state, ...patch }
    if (!this.closed) this.notify(this.state)
  }
  private loading(message: string): void { if (!this.closed && this.statusReaders) this.notifyLoading(message) }
  private fail(worker: ChildProcess, error: Error): void {
    if (this.worker !== worker) return
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear(); this.update({ phase: 'idle', message: error.message })
  }
  private post(message: object): void {
    const worker = this.worker
    if (!worker) return
    if (!worker.connected) { this.fail(worker, new Error('The similarity process disconnected. Retry after it exits.')); return }
    try { worker.send(message, error => { if (error) this.fail(worker, error) }) }
    catch (error) { this.fail(worker, error instanceof Error ? error : new Error(String(error))) }
  }
  private request<T>(kind: string, request?: number | string | SimilarityPageRequest | SimilarityRegionRequest): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The local library changed.'))
    if (!this.worker) {
      const config = {
        catalog: this.catalog.filename, index: this.indexPath, model: this.modelPath, ffmpeg: this.ffmpeg,
        source: this.catalog.source, priority: this.priority
      }
      // The Monterey ONNX addon cannot reliably register again in a recreated
      // Worker inside the same Electron process. Give each runtime a fresh
      // process, as the existing Pro Tools helper does, and keep IPC local.
      const options: ForkOptions & Pick<SpawnOptions, 'windowsHide'> = {
        execPath: process.execPath, execArgv: [], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true
      }
      const worker = fork(join(__dirname, 'similarityWorker.js'), [JSON.stringify(config)], options)
      this.worker = worker
      this.workerExit = new Promise(resolve => worker.once('close', code => resolve(code ?? 1)))
      worker.on('message', (input: unknown) => {
        if (this.closed || this.worker !== worker) return
        if (!input || typeof input !== 'object' || Array.isArray(input)) return
        const message = input as { loading?: string; progress?: SimilarityStatus; id?: number; error?: string; value?: unknown }
        if (typeof message.loading === 'string') { this.loading(message.loading); return }
        if (message.progress) { this.update({ ...message.progress, modelReady: this.state.modelReady, textModelReady: this.state.textModelReady }); return }
        if (typeof message.id !== 'number') return
        const pending = this.pending.get(message.id)
        if (!pending) return
        this.pending.delete(message.id)
        if (message.error) pending.reject(new Error(message.error)); else pending.resolve(message.value)
      })
      let stderr = ''
      worker.stderr?.on('data', part => { stderr = (stderr + part.toString()).slice(-4000) })
      worker.on('error', error => this.fail(worker, error))
      worker.on('close', (code, signal) => {
        this.fail(worker, new Error(`Similarity engine exited (${signal ?? code}).${stderr.trim() ? ` ${stderr.trim()}` : ''}`))
        if (this.worker === worker) this.worker = undefined
      })
      worker.unref(); worker.channel?.unref()
    }
    return new Promise<T>((resolve, reject) => {
      const id = ++this.nextId
      this.pending.set(id, { resolve: value => resolve(value as T), reject })
      this.post({ id, kind, request })
    })
  }
  async status(): Promise<SimilarityStatus> {
    this.statusReaders++
    try {
    this.loading('Checking local model files…')
    const [modelReady, textModelReady] = await Promise.all([
      similarityModelReady(this.modelPath), similarityModelReady(this.modelPath, 'text')
    ])
    this.loading('Waiting for the local similarity engine…')
    const status = await this.request<SimilarityStatus>('status')
    if (!this.busy || this.kind === 'scan' || this.kind?.startsWith('search')) {
      this.update({ ...status, modelReady, textModelReady })
    } else this.update({ libraryTotal: status.libraryTotal, indexed: status.indexed, scan: status.scan, modelReady, textModelReady })
    return this.state
    } finally { this.statusReaders-- }
  }
  async prepare(kind: 'audio' | 'text' = 'audio'): Promise<SimilarityStatus> {
    if (this.closed) throw new Error('The local library changed.')
    if (this.busy) throw new Error('Stop the current similarity operation first.')
    this.busy = true; const controller = new AbortController(); this.download = controller
    const total = similarityModelBytes(kind)
    this.update({ phase: 'download', done: 0, total, message: kind === 'text'
      ? 'Downloading and verifying the optional 129 MB CLAP text model…' : 'Downloading and verifying the 34 MB CLAP model…' })
    let last = 0
    try {
      await prepareSimilarityModel(this.modelPath, controller.signal, (done, total) => {
        if (Date.now() - last > 150 || done === total) { last = Date.now(); this.update({ done, total }) }
      }, kind)
      if (kind === 'text') this.textReady = true; else this.ready = true
      this.update({ phase: 'idle', ...(kind === 'text' ? { textModelReady: true } : { modelReady: true }),
        message: kind === 'text' ? 'CLAP text model ready. Existing audio signatures can be searched without rescanning.'
          : 'Local model ready. Audio analysis stays on this computer.' })
      return this.state
    } catch (error) {
      this.update({ phase: 'idle', message: controller.signal.aborted ? 'Model download stopped.' : 'Model download failed.' })
      if (controller.signal.aborted) return this.state
      throw error
    } finally { this.busy = false; this.download = undefined }
  }
  private async verify(kind: 'audio' | 'text' = 'audio'): Promise<void> {
    if (kind === 'text' ? this.textReady : this.ready) return
    if (!await similarityModelReady(this.modelPath, kind)) throw new Error(kind === 'text'
      ? 'Download the optional CLAP text model in Settings → Similarity Engine first.' : 'Download the local model first.')
    const controller = new AbortController(); this.download = controller
    try {
      await prepareSimilarityModel(this.modelPath, controller.signal, () => {}, kind)
      if (kind === 'text') this.textReady = true; else this.ready = true
    }
    finally { this.download = undefined }
  }
  private async run<T>(kind: string, request?: number | string | SimilarityRegionRequest): Promise<T> {
    if (this.closed) throw new Error('The local library changed.')
    if (this.busy) throw new Error('Stop the current similarity operation first.')
    this.busy = true
    this.kind = kind
    const version = this.version
    try {
      if (kind === 'scan' || kind === 'search-region') await this.verify()
      else if (kind === 'search-text') await this.verify('text')
      if (version !== this.version) throw new Error('Similarity operation stopped.')
      return await this.request<T>(kind, request)
    } catch (error) {
      if (!this.closed && version !== this.version && kind === 'scan') {
        this.update({ phase: 'idle', message: 'Scan paused. Resume continues from the saved position.' })
        return this.state as T
      }
      throw error
    }
    finally { this.busy = false; this.kind = undefined }
  }
  scan(): Promise<SimilarityStatus> {
    if (this.busy) return Promise.reject(new Error('Stop the current similarity operation first.'))
    const task = this.run<SimilarityStatus>('scan'); this.scanning = task
    const clear = (): void => { if (this.scanning === task) this.scanning = undefined }
    void task.then(clear, clear)
    return task
  }
  referenceStatus(id: number): Promise<SimilarityReferenceStatus> {
    if (!Number.isSafeInteger(id) || id <= 0) return Promise.reject(new Error('Select a local reference sound.'))
    return this.request('reference-status', id)
  }
  async search(id: number): Promise<SimilaritySearch> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Select a local reference sound.')
    return this.query('search', id)
  }
  searchText(text: unknown): Promise<SimilaritySearch> {
    return this.query('search-text', clapTextQuery(text))
  }
  async searchRegion(value: unknown): Promise<SimilaritySearch> {
    return this.query('search-region', similarityRegionRequest(value))
  }
  page(value: unknown): Promise<SimilarityResultPage> {
    return this.request('text-page', similarityPageRequest(value))
  }
  private async query(kind: 'search' | 'search-text' | 'search-region', request: number | string | SimilarityRegionRequest): Promise<SimilaritySearch> {
    const query = ++this.queryVersion, previous = this.searching
    if (previous) { if (this.kind?.startsWith('search')) this.interrupt(); await previous.catch(() => {}) }
    if (query !== this.queryVersion || this.closed) throw new Error('Similarity search canceled.')
    if (kind === 'search') {
      const reference = await this.referenceStatus(request as number)
      if (query !== this.queryVersion || this.closed) throw new Error('Similarity search canceled.')
      if (!reference.available) throw new Error(reference.message)
    }
    const background = this.scanning, stops = this.manualStops
    const task = (async (): Promise<SimilaritySearch> => {
      try {
        if (background) { this.interrupt(); await background.catch(() => {}) }
        if (query !== this.queryVersion || this.closed || stops !== this.manualStops) throw new Error('Similarity search canceled.')
        this.post({ kind: 'clear-text-results' })
        const result = await this.run<SimilaritySearch>(kind, request)
        if (query !== this.queryVersion) throw new Error('Similarity search canceled.')
        return result
      } finally {
        if (background && !this.closed && stops === this.manualStops && !this.state.scan?.complete)
          void this.scan().catch(error => this.update({ phase: 'idle', message: error instanceof Error ? error.message : String(error) }))
      }
    })()
    this.searching = task
    try { return await task } finally { if (this.searching === task) this.searching = undefined }
  }
  private interrupt(): void {
    this.version++
    this.download?.abort(new Error('Similarity operation stopped.'))
    this.post({ kind: 'stop' })
  }
  cancelSearch(): void {
    this.queryVersion++
    this.post({ kind: 'clear-text-results' })
    if (this.kind?.startsWith('search')) this.interrupt()
  }
  stop(): void {
    if (!this.busy && !this.searching) return
    this.manualStops++; this.queryVersion++; this.interrupt()
  }
  suspend(): () => void {
    this.priority++
    this.post({ kind: 'priority', priority: this.priority })
    let released = false
    return () => {
      if (released) return
      released = true; this.priority--
      this.post({ kind: 'priority', priority: this.priority })
    }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    this.stop()
    const worker = this.worker; this.worker = undefined
    for (const pending of this.pending.values()) pending.reject(new Error('The local library changed.'))
    this.pending.clear()
    // ONNX owns native resources. Let current decoding/inference finish unwinding
    // before the worker closes its databases and exits naturally.
    this.closing = (async () => {
      if (worker) {
        worker.ref(); worker.channel?.ref()
        if (worker.connected) {
          const disconnect = (): void => { if (worker.connected) worker.disconnect() }
          try { worker.send({ kind: 'close' }, error => { if (error) disconnect() }) }
          catch { disconnect() }
        }
      }
      await this.workerExit
    })()
    return this.closing
  }
}
