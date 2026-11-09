import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CatalogQuery } from './catalogQuery'

const lanes = new Map<string, { worker: Worker; pending: Map<number, {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}> }>()
let nextId = 0

export function readCatalog<T>(filename: string, query: CatalogQuery): Promise<T> {
  const key = query.kind === 'page' ? 'page' : 'summary'
  let lane = lanes.get(key)
  if (!lane) {
    const worker = new Worker(join(__dirname, 'catalogQuery.js'))
    const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
    lane = { worker, pending }
    lanes.set(key, lane)
    worker.on('message', ({ id, value, error }) => {
      const job = pending.get(id)
      if (!job) return
      pending.delete(id)
      if (error) job.reject(new Error(error))
      else job.resolve(value)
    })
    const fail = (error: Error): void => {
      if (lanes.get(key)?.worker === worker) lanes.delete(key)
      for (const job of pending.values()) job.reject(error)
      pending.clear()
    }
    worker.on('error', fail)
    worker.on('exit', code => fail(new Error(`Catalog reader exited (${code})`)))
    worker.unref()
  }
  const { worker, pending } = lane
  const id = ++nextId
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: value => resolve(value as T), reject })
    worker.postMessage({ id, filename, query })
  })
}

export function closeCatalogReaders(): void {
  for (const lane of lanes.values()) void lane.worker.terminate()
  lanes.clear()
}
