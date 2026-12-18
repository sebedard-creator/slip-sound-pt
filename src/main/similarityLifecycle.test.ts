import { expect, it, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'
import type { OpenCatalog } from './catalogs'
import type { SimilarityRegionRequest } from '../shared/similarity'
const state = vi.hoisted(() => ({ ready: vi.fn(), prepare: vi.fn(), worker: vi.fn() }))
vi.mock('./similarityModel', () => ({ similarityModelReady: state.ready, prepareSimilarityModel: state.prepare,
  similarityModelBytes: (kind: string) => kind === 'text' ? 128713429 : 34302208 }))
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), fork: state.worker }))
import { SimilarityLab } from './similarity'
beforeEach(() => { vi.clearAllMocks(); state.worker.mockReset(); state.prepare.mockReset(); state.ready.mockResolvedValue(true); state.prepare.mockResolvedValue(undefined) })
const catalog = { filename: '/catalogs/local.sqlite', source: { folder: '/Audio', identity: 'source', openedAt: 1 } } as OpenCatalog

it('honors Pause during model verification without starting a queued full scan afterward', async () => {
  let checking = false
  state.prepare.mockImplementation((_root, signal: AbortSignal) => new Promise((_resolve, reject) => {
    checking = true; signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const pending = engine.scan()
  await vi.waitFor(() => expect(checking).toBe(true))
  engine.stop()
  expect((await pending).phase).toBe('idle')
  expect(state.worker).not.toHaveBeenCalled()
  await engine.close()
})

it('does not recreate a worker from a delayed status reply after the library is closed', async () => {
  let release!: (ready: boolean) => void
  state.ready.mockImplementation((_root, kind) => kind === 'text' ? Promise.resolve(false) : new Promise(resolve => { release = resolve }))
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const pending = engine.status()
  await engine.close(); release(true)
  await expect(pending).rejects.toThrow('library changed')
  expect(state.worker).not.toHaveBeenCalled()
})

class ControlledWorker extends EventEmitter {
  connected = true
  channel = { ref: vi.fn(), unref: vi.fn() }
  kill = vi.fn(() => true)
  analyzed = true
  libraryTotal = 2
  holdAnalysis = false
  private closing = false
  terminate = vi.fn(async () => 0)
  messages: { id?: number; kind: string; request?: number | string | SimilarityRegionRequest }[] = []
  current?: { id?: number; kind: string; request?: number | string | SimilarityRegionRequest }
  postMessage(message: { id?: number; kind: string; request?: number | string | SimilarityRegionRequest }): void {
    this.messages.push(message)
    if (message.kind === 'status') queueMicrotask(() => this.emit('message', { id: message.id, value: {
      phase: this.current?.kind === 'scan' ? 'analyze' : this.current?.kind.startsWith('search') ? 'search' : 'idle',
      modelReady: false, indexed: this.analyzed ? 2 : 0, libraryTotal: this.libraryTotal,
      done: 0, total: 0, reused: 0, failed: 0, message: 'Ready'
    } }))
    if (message.kind === 'reference-status') queueMicrotask(() => this.emit('message', { id: message.id, value: { available: this.analyzed, message: this.analyzed ? 'Ready' : 'This clip has not been analyzed yet.' } }))
    if (message.kind === 'scan' || message.kind.startsWith('search')) this.current = message
    if (message.kind === 'close') this.closing = true
    if ((message.kind === 'stop' || message.kind === 'close') && this.current && !this.holdAnalysis) {
      const current = this.current; this.current = undefined
      queueMicrotask(() => this.emit('message', current.kind === 'scan'
        ? { id: current.id, value: { phase: 'idle', scan: { complete: false } } }
        : { id: current.id, error: 'Search canceled' }))
    }
    if (this.closing && !this.holdAnalysis) queueMicrotask(() => { this.connected = false; this.emit('close', 0) })
  }
  send(message: { id?: number; kind: string; request?: number | string | SimilarityRegionRequest }, callback?: (error: null) => void): boolean { this.postMessage(message); callback?.(null); return true }
  disconnect(): void { this.connected = false; this.postMessage({ kind: 'close' }) }
  finishAnalysis(): void { this.holdAnalysis = false; this.postMessage({ kind: 'stop' }) }
  finishQuery(): void {
    const current = this.current!; this.current = undefined
    this.emit('message', { id: current.id, value: { matches: [] } })
  }
  unref(): this { return this }
  ref(): this { return this }
}

it('waits for native analysis to drain before changing libraries, without forcibly terminating its worker', async () => {
  const worker = new ControlledWorker(); worker.holdAnalysis = true
  state.worker.mockImplementation(function (): ControlledWorker { return worker })
  const notify = vi.fn(), engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', notify)
  const scanning = engine.scan().catch(error => error)
  await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  const resume = engine.suspend()
  let closed = false
  const closing = engine.close().then(() => { closed = true })
  await Promise.resolve()
  expect(worker.terminate).not.toHaveBeenCalled()
  expect(worker.kill).not.toHaveBeenCalled()
  expect(worker.messages.some(message => message.kind === 'close')).toBe(true)
  expect(closed).toBe(false)
  notify.mockClear()
  worker.emit('message', { progress: { phase: 'analyze', message: 'Old library' } })
  expect(notify).not.toHaveBeenCalled()
  await expect(engine.status()).rejects.toThrow('library changed')
  worker.finishAnalysis()
  await closing; await scanning
  expect(closed).toBe(true)
  await engine.close(); resume()
  expect(worker.messages.filter(message => message.kind === 'close')).toHaveLength(1)
  expect(state.worker).toHaveBeenCalledTimes(1)
})

it.each([false, true])('makes saved analysis available on demand without a model download or automatic scan (analyzed=%s)', async analyzed => {
  const worker = new ControlledWorker(); worker.analyzed = analyzed
  state.worker.mockImplementation(function (): ControlledWorker { return worker })
  state.ready.mockResolvedValue(false)
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const status = await engine.status()
  expect(status.indexed).toBe(analyzed ? 2 : 0)
  expect(status.modelReady).toBe(false)
  expect((await engine.referenceStatus(17)).available).toBe(analyzed)
  expect(worker.messages.map(message => message.kind)).toEqual(['status', 'reference-status'])
  if (analyzed) {
    const querying = engine.search(17)
    await vi.waitFor(() => expect(worker.current?.kind).toBe('search'))
    worker.finishQuery(); await querying
  } else await expect(engine.search(17)).rejects.toThrow('not been analyzed')
  expect(worker.messages.some(message => message.kind === 'scan')).toBe(false)
  expect(state.prepare).not.toHaveBeenCalled()
  await engine.close()
})

it('temporarily interrupts a full scan for a query and resumes it afterward', async () => {
  const worker = new ControlledWorker(); state.worker.mockImplementation(function (): ControlledWorker { return worker })
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const scanning = engine.scan()
  await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  const querying = engine.search(17)
  await vi.waitFor(() => expect(worker.current?.kind).toBe('search'))
  expect(worker.current?.request).toBe(17)
  worker.finishQuery(); expect((await querying).matches).toEqual([]); await scanning
  await vi.waitFor(() => expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(2))
  await engine.close()
})

it.each([false, true])('query cancellation resumes scanning unless the user explicitly pauses all work (pause=%s)', async pause => {
  const worker = new ControlledWorker(); state.worker.mockImplementation(function (): ControlledWorker { return worker })
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const scanning = engine.scan(); await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  const querying = engine.search(5); await vi.waitFor(() => expect(worker.current?.kind).toBe('search'))
  if (pause) engine.stop(); else engine.cancelSearch()
  await expect(querying).rejects.toThrow(/canceled/); await scanning
  if (!pause) await vi.waitFor(() => expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(2))
  else expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(1)
  await engine.close()
})

it('refuses an unanalyzed reference without interrupting a running scan or starting a query', async () => {
  const worker = new ControlledWorker(); worker.analyzed = false
  state.worker.mockImplementation(function (): ControlledWorker { return worker })
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const scanning = engine.scan(); const handled = scanning.catch(() => {})
  await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  await expect(engine.search(17)).rejects.toThrow('not been analyzed')
  expect(worker.current?.kind).toBe('scan')
  expect(worker.messages.some(message => message.kind === 'search' || message.kind === 'stop')).toBe(false)
  await engine.close(); await handled
})

it('refreshes the current library total while a scan runs without starting or cancelling analysis', async () => {
  const worker = new ControlledWorker(); state.worker.mockImplementation(function (): ControlledWorker { return worker })
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  expect((await engine.status()).libraryTotal).toBe(2)
  const task = engine.scan(); await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  worker.libraryTotal = 5
  const status = await engine.status()
  expect(status.libraryTotal).toBe(5); expect(status.phase).toBe('analyze')
  expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(1)
  expect(worker.messages.some(message => message.kind === 'stop')).toBe(false)
  engine.stop(); await task; await engine.close()
})

it('refreshes library counts during model download without replacing its byte progress or phase', async () => {
  const worker = new ControlledWorker(); worker.libraryTotal = 7
  state.worker.mockImplementation(function (): ControlledWorker { return worker })
  let finish!: () => void
  state.prepare.mockImplementation((_root, _signal, progress) => {
    progress(10, 100); return new Promise<void>(resolve => { finish = resolve })
  })
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const pending = engine.prepare()
  const status = await engine.status()
  expect(status.libraryTotal).toBe(7); expect(status.phase).toBe('download')
  expect(status.done).toBe(10); expect(status.total).toBe(100)
  expect(worker.messages.some(message => message.kind === 'scan')).toBe(false)
  finish(); await pending; await engine.close()
})

it('queries an unindexed source region and resumes background scanning', async () => {
  const worker = new ControlledWorker(); worker.analyzed = false
  state.worker.mockImplementation(() => worker)
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const scanning = engine.scan(); await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  const region = { id: 17, path: '/Audio/source.wav', region: { start: 1.000125, end: 1.500125 } }
  const querying = engine.searchRegion(region)
  await vi.waitFor(() => expect(worker.current?.kind).toBe('search-region'))
  expect(worker.current?.request).toEqual(region)
  expect(worker.messages.some(message => message.kind === 'reference-status')).toBe(false)
  expect(state.prepare).toHaveBeenCalledWith(expect.any(String), expect.any(AbortSignal), expect.any(Function), 'audio')
  worker.finishQuery(); await querying; await scanning
  await vi.waitFor(() => expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(2))
  await engine.close()
})

it('cancels selected-region searches and rejects malformed bounds before starting native work', async () => {
  const worker = new ControlledWorker(); state.worker.mockImplementation(() => worker)
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const request = { id: 17, path: '/Audio/source.wav', region: { start: 1, end: 2 } }
  for (const region of [{ start: -1, end: 2 }, { start: 2, end: 1 }, { start: 0, end: Infinity }, { start: NaN, end: 2 }])
    await expect(engine.searchRegion({ ...request, region })).rejects.toThrow('valid audio region')
  await expect(engine.searchRegion({ ...request, path: '/Audio/bad\0.wav' })).rejects.toThrow('local reference')
  expect(state.worker).not.toHaveBeenCalled()
  const querying = engine.searchRegion(request)
  await vi.waitFor(() => expect(worker.current?.kind).toBe('search-region'))
  engine.cancelSearch()
  await expect(querying).rejects.toThrow(/canceled/)
  await engine.close()
})

it('searches from text without a selected audio reference, pausing and resuming the background scan', async () => {
  const worker = new ControlledWorker(); state.worker.mockImplementation(function (): ControlledWorker { return worker })
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const scanning = engine.scan(); await vi.waitFor(() => expect(worker.current?.kind).toBe('scan'))
  const querying = engine.searchText('  heavy front door closing  ')
  await vi.waitFor(() => expect(worker.current?.kind).toBe('search-text'))
  expect(worker.current?.request).toBe('heavy front door closing')
  expect(worker.messages.some(message => message.kind === 'reference-status')).toBe(false)
  expect(state.prepare).toHaveBeenCalledWith(expect.any(String), expect.any(AbortSignal), expect.any(Function), 'text')
  worker.finishQuery(); expect((await querying).matches).toEqual([]); await scanning
  await vi.waitFor(() => expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(2))
  await engine.close()
})

it('cancels text-model verification without creating a native worker or starting a scan', async () => {
  let checking = false
  state.prepare.mockImplementation((_root, signal: AbortSignal) => new Promise((_resolve, reject) => {
    checking = true; signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const querying = engine.searchText('birds singing').catch(error => error)
  await vi.waitFor(() => expect(checking).toBe(true))
  engine.cancelSearch()
  expect(await querying).toBeInstanceOf(Error)
  expect(state.worker).not.toHaveBeenCalled()
  await engine.close()
})

it('prepares only the optional text model and reports its own download size/readiness', async () => {
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const status = await engine.prepare('text')
  expect(state.prepare).toHaveBeenCalledWith(expect.any(String), expect.any(AbortSignal), expect.any(Function), 'text')
  expect(status.textModelReady).toBe(true)
  expect(status.modelReady).toBe(false)
  expect(status.total).toBe(128713429)
  expect(state.worker).not.toHaveBeenCalled()
  await engine.close()
})

it('starts a fresh Node process per library runtime with local advanced IPC and no inherited debugger arguments', async () => {
  state.worker.mockImplementation(() => new ControlledWorker())
  for (let i = 0; i < 2; i++) {
    const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
    await engine.status(); await engine.close()
  }
  expect(state.worker).toHaveBeenCalledTimes(2)
  const [entry, args, options] = state.worker.mock.calls[0]
  expect(entry).toMatch(/similarityWorker\.js$/)
  expect(JSON.parse(args[0])).toMatchObject({ catalog: catalog.filename, ffmpeg: '/ffmpeg', priority: 0 })
  expect(options).toMatchObject({ execPath: process.execPath, execArgv: [], serialization: 'advanced', windowsHide: true,
    env: { ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
})

it('rejects active requests on native-process exit and starts a clean runtime on the next request', async () => {
  const first = new ControlledWorker(), second = new ControlledWorker()
  state.worker.mockReturnValueOnce(first).mockReturnValueOnce(second)
  const engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', () => {})
  const scanning = engine.scan(); const handled = expect(scanning).rejects.toThrow('exited')
  await vi.waitFor(() => expect(first.current?.kind).toBe('scan'))
  first.connected = false; first.emit('close', 1)
  await handled
  expect((await engine.status()).indexed).toBe(2)
  expect(state.worker).toHaveBeenCalledTimes(2)
  expect(first.kill).not.toHaveBeenCalled(); await engine.close()
})

it('reports status-loading stages without publishing placeholder signature counts or late progress', async () => {
  const worker = new ControlledWorker(), original = worker.postMessage.bind(worker)
  worker.postMessage = message => { if (message.kind === 'status') worker.messages.push(message); else original(message) }
  state.worker.mockReturnValue(worker)
  const notify = vi.fn(), loading = vi.fn(), engine = new SimilarityLab(catalog, '/private/similarity', '/ffmpeg', notify, loading)
  const pending = engine.status()
  await vi.waitFor(() => expect(worker.messages.some(message => message.kind === 'status')).toBe(true))
  worker.emit('message', { loading: 'Counting saved audio signatures…' })
  expect(loading).toHaveBeenLastCalledWith('Counting saved audio signatures…')
  expect(notify).not.toHaveBeenCalled()
  const request = worker.messages.find(message => message.kind === 'status')!
  worker.emit('message', { id: request.id, value: { phase: 'idle', indexed: 367919, done: 0, total: 0, reused: 0, failed: 0, message: 'Ready' } })
  expect((await pending).indexed).toBe(367919)
  expect(notify).toHaveBeenCalledOnce()
  const events = loading.mock.calls.length
  worker.emit('message', { loading: 'Late stage' }); expect(loading).toHaveBeenCalledTimes(events)
  await engine.close()
})
