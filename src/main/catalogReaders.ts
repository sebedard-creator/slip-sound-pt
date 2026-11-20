import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CatalogQuery } from './catalogQuery'

type Job = {
  id: number
  filename: string
  query: CatalogQuery
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}
type Lane = { worker: Worker; active?: Job; queued?: Job }
const lanes = new Map<CatalogQuery['kind'], Lane>()
let nextId = 0

function dispatch(lane: Lane, job: Job): void {
  lane.active = job
  lane.worker.postMessage({ id: job.id, filename: job.filename, query: job.query })
}
function rejectJobs(lane: Lane, error: Error): void {
  lane.active?.reject(error)
  lane.queued?.reject(error)
  lane.active = undefined
  lane.queued = undefined
}

export function readCatalog<T>(filename: string, query: CatalogQuery): Promise<T> {
  const key = query.kind
  let lane = lanes.get(key)
  if (!lane) {
    const worker = new Worker(join(__dirname, 'catalogQuery.js'))
    lane = { worker }
    const owned = lane
    lanes.set(key, lane)
    worker.on('message', ({ id, value, error }) => {
      const active = owned.active
      if (!active || active.id !== id) return
      owned.active = undefined
      if (error) active.reject(new Error(error))
      else active.resolve(value)
      const next = owned.queued
      owned.queued = undefined
      if (next) dispatch(owned, next)
    })
    const fail = (error: Error): void => {
      if (lanes.get(key) === owned) lanes.delete(key)
      rejectJobs(owned, error)
    }
    worker.on('error', fail)
    worker.on('exit', (code) => fail(new Error(`Catalog reader exited (${code})`)))
    worker.unref()
  }
  const owned = lane
  return new Promise<T>((resolve, reject) => {
    const job: Job = {
      id: ++nextId,
      filename,
      query,
      resolve: (value) => resolve(value as T),
      reject
    }
    if (!owned.active) dispatch(owned, job)
    else {
      // At most one running query and its latest replacement per operation.
      owned.queued?.reject(new Error('Catalog query superseded'))
      owned.queued = job
    }
  })
}

export function closeCatalogReaders(): Promise<void> {
  const pending: Promise<number>[] = []
  for (const lane of lanes.values()) {
    rejectJobs(lane, new Error('Catalog reader closed'))
    pending.push(lane.worker.terminate())
  }
  lanes.clear()
  return Promise.all(pending).then(() => {})
}
