import { afterEach, expect, it, vi } from 'vitest'
import { closeCatalogReaders, readCatalog } from './catalogReaders'

const state = vi.hoisted(() => ({
  workers: [] as Array<{
    sent: Array<{ id: number; filename: string; query: unknown }>
    handlers: Map<string, (...args: any[]) => void>
    terminate: ReturnType<typeof vi.fn>
  }>
}))
vi.mock('node:worker_threads', () => ({
  Worker: class {
    sent: Array<{ id: number; filename: string; query: unknown }> = []
    handlers = new Map<string, (...args: any[]) => void>()
    terminate = vi.fn(async () => 0)
    constructor() {
      state.workers.push(this)
    }
    on(event: string, handler: (...args: any[]) => void) {
      this.handlers.set(event, handler)
    }
    unref() {}
    postMessage(message: { id: number; filename: string; query: unknown }) {
      this.sent.push(message)
    }
  }
}))
afterEach(() => {
  closeCatalogReaders()
  state.workers.length = 0
})

it('keeps only the latest queued page instead of accumulating stale searches', async () => {
  const first = readCatalog('a.sqlite', { kind: 'page', params: { query: 'w' } })
  const superseded = readCatalog('a.sqlite', { kind: 'page', params: { query: 'wi' } }).catch(
    (error) => error.message
  )
  const latest = readCatalog('a.sqlite', { kind: 'page', params: { query: 'wind' } })
  const worker = state.workers[0]
  expect(worker.sent).toHaveLength(1)
  worker.handlers.get('message')!({ id: worker.sent[0].id, value: ['old'] })
  expect(worker.sent).toHaveLength(2)
  expect(worker.sent[1].query).toMatchObject({ params: { query: 'wind' } })
  worker.handlers.get('message')!({ id: worker.sent[1].id, value: ['new'] })
  expect(await first).toEqual(['old'])
  expect(await superseded).toContain('superseded')
  expect(await latest).toEqual(['new'])
})

it('does not put selection or count work ahead of interactive page searches', async () => {
  const jobs = [
    readCatalog('a.sqlite', { kind: 'selection', params: { query: '' }, afterId: 0 }),
    readCatalog('a.sqlite', { kind: 'count', params: { query: '' } }),
    readCatalog('a.sqlite', { kind: 'page', params: { query: 'wind' } })
  ]
  expect(state.workers).toHaveLength(3)
  for (const worker of state.workers)
    worker.handlers.get('message')!({ id: worker.sent[0].id, value: [] })
  await Promise.all(jobs)
})

it('rejects active and queued work when closing a catalog', async () => {
  const first = readCatalog('a.sqlite', { kind: 'page', params: { query: '' } }).catch(
    (error) => error.message
  )
  const next = readCatalog('b.sqlite', { kind: 'page', params: { query: '' } }).catch(
    (error) => error.message
  )
  closeCatalogReaders()
  expect(await first).toContain('closed')
  expect(await next).toContain('closed')
  expect(state.workers[0].terminate).toHaveBeenCalledTimes(1)
})

it('waits for every worker to release its SQLite connection before closure completes', async () => {
  const pending = readCatalog('a.sqlite', { kind: 'page', params: { query: 'wind' } }).catch(
    () => {}
  )
  let release!: () => void
  state.workers[0].terminate.mockImplementation(
    () =>
      new Promise<number>((resolve) => {
        release = () => resolve(0)
      })
  )
  let closed = false
  const closing = closeCatalogReaders().then(() => {
    closed = true
  })
  await Promise.resolve()
  expect(closed).toBe(false)
  release()
  await closing
  await pending
  expect(closed).toBe(true)
})
