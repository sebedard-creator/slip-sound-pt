import { expect, it, vi } from 'vitest'
import { ProToolsOperation } from './proToolsOperation'

it('cancels preparation, preserves its request ID, and refuses a handoff afterwards', () => {
  const send = vi.fn()
  const operation = new ProToolsOperation('operation-1', send)
  expect(operation.cancel()).toBe(true)
  expect(operation.signal.aborted).toBe(true)
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ operationId: 'operation-1', phase: 'cancelling', canCancel: false }))
  expect(() => operation.handoff()).toThrow()
  expect(operation.isCancellation(operation.signal.reason)).toBe(true)
  expect(operation.isCancellation(new AggregateError([operation.signal.reason, new Error('cleanup failed')]))).toBe(false)
})

it('cannot abort a Pro Tools handoff or classify its failure as a safe cancellation', () => {
  const send = vi.fn()
  const operation = new ProToolsOperation('operation-2', send)
  operation.handoff()
  expect(operation.cancel()).toBe(false)
  expect(operation.signal.aborted).toBe(false)
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'place', canCancel: false }))
})

it('reopens cancellation only after a confirmed handoff when preparing another sequence item', () => {
  const operation = new ProToolsOperation('sequence', vi.fn())
  expect(() => operation.prepareNext({ message: 'Placed', retryable: false })).toThrow()
  operation.handoff()
  expect(() => operation.prepareNext({ error: 'Unknown', retryable: false })).toThrow()
  expect(operation.cancel()).toBe(false)
  operation.prepareNext({ message: 'Placed', retryable: false })
  expect(operation.cancel()).toBe(true)
})

it('throttles byte updates while always delivering phase transitions and completion', () => {
  const send = vi.fn()
  const operation = new ProToolsOperation('operation-3', send)
  vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    for (let completed = 0; completed <= 100; completed++) operation.report({ phase: 'source', message: 'Checking source', completed, total: 100 })
    expect(send).toHaveBeenCalledTimes(2)
    operation.report({ phase: 'render', message: 'Preparing audio' })
    expect(send).toHaveBeenCalledTimes(3)
  } finally { vi.restoreAllMocks() }
})
