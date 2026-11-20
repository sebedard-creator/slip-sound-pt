import { afterEach, expect, it, vi } from 'vitest'
import { cancelProToolsOperation, connectProToolsProgress, proToolsProgress, runProToolsOperation } from './proToolsProgress'
import type { ProToolsProgress } from '../../shared/proTools'

afterEach(() => vi.unstubAllGlobals())
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it('cancels the initial read-only target query without starting a backend transfer', async () => {
  const query = deferred<void>()
  const start = vi.fn()
  const task = runProToolsOperation('long.wav', async operation => {
    await query.promise
    return operation.remote(async () => { start(); return true })
  })
  const rejected = expect(task).rejects.toMatchObject({ name: 'AbortError' })
  await cancelProToolsOperation()
  query.resolve()
  await rejected
  expect(start).not.toHaveBeenCalled()
  expect(proToolsProgress()).toBeNull()
})

it('does not turn a rejected late cancellation into a cancelled placement', async () => {
  const work = deferred<{ message: string }>()
  const cancel = vi.fn(async () => false)
  vi.stubGlobal('window', { api: { cancelProToolsOperation: cancel } })
  const task = runProToolsOperation('long.wav', operation => operation.remote(() => work.promise))
  await cancelProToolsOperation()
  expect(cancel).toHaveBeenCalledWith(proToolsProgress()!.operationId)
  expect(proToolsProgress()?.canCancel).toBe(false)
  expect(proToolsProgress()?.cancelling).toBe(false)
  work.resolve({ message: 'Placed' })
  await expect(task).resolves.toEqual({ message: 'Placed' })
  expect(proToolsProgress()).toBeNull()
})

it('ignores other operation IDs, cancels only its own request, and clears progress after cleanup', async () => {
  let update!: (progress: ProToolsProgress) => void
  const work = deferred<{ cancelled: boolean }>()
  const cancel = vi.fn(async () => true)
  vi.stubGlobal('window', { api: { cancelProToolsOperation: cancel, onProToolsProgress: (listener: typeof update) => {
    update = listener; return () => {}
  } } })
  const disconnect = connectProToolsProgress()
  const task = runProToolsOperation('long.wav', operation => operation.remote(() => work.promise))
  const rejected = expect(task).rejects.toMatchObject({ name: 'AbortError' })
  const id = proToolsProgress()!.operationId
  update({ operationId: 'old-request', canCancel: false, phase: 'place', message: 'Wrong operation' })
  expect(proToolsProgress()?.phase).toBe('target')
  update({ operationId: id, canCancel: true, phase: 'source', message: 'Checking source', completed: 10, total: 100, unit: 'bytes' })
  expect(proToolsProgress()?.completed).toBe(10)
  await cancelProToolsOperation()
  expect(proToolsProgress()?.phase).toBe('cancelling')
  expect(proToolsProgress()?.total).toBeUndefined()
  work.resolve({ cancelled: true })
  await rejected
  expect(proToolsProgress()).toBeNull()
  disconnect()
})

it('clears measured preparation percentages when Pro Tools cannot report its internal progress', async () => {
  let update!: (progress: ProToolsProgress) => void
  const work = deferred<{ message: string }>()
  vi.stubGlobal('window', { api: { onProToolsProgress: (listener: typeof update) => { update = listener; return () => {} } } })
  const disconnect = connectProToolsProgress()
  const task = runProToolsOperation('long.wav', operation => operation.remote(() => work.promise))
  const id = proToolsProgress()!.operationId
  update({ operationId: id, canCancel: true, phase: 'verify', message: 'Verifying', completed: 100, total: 100, unit: 'bytes' })
  update({ operationId: id, canCancel: false, phase: 'place', message: 'Waiting for Pro Tools' })
  expect(proToolsProgress()?.completed).toBeUndefined()
  expect(proToolsProgress()?.total).toBeUndefined()
  expect(proToolsProgress()?.unit).toBeUndefined()
  work.resolve({ message: 'Placed' })
  await task
  disconnect()
})
