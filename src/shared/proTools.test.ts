import { expect, it } from 'vitest'
import { isConfirmedPlacement, proToolsFillFrames } from './proTools'

it('uses the selection length in samples and leaves cursor-only transfers uncapped', () => {
  expect(proToolsFillFrames({ position: '0', selectionEnd: '48000' })).toBe(48000)
  expect(proToolsFillFrames({ position: '123', selectionEnd: '124' })).toBe(1)
  expect(proToolsFillFrames({ position: '900', selectionEnd: '900' })).toBeUndefined()
  expect(proToolsFillFrames({ position: '900' })).toBeUndefined()
  expect(proToolsFillFrames({ position: '90071992547409930', selectionEnd: '90071992547409940' })).toBe(10)
})

it.each([
  { position: '900', selectionEnd: '899' },
  { position: null, selectionEnd: '1000' },
  { position: '900', selectionEnd: 'bad' },
  { position: '-1', selectionEnd: '1000' },
  { position: '0', selectionEnd: '9007199254740992' }
])('rejects invalid or unsafe fill bounds: %j', target => {
  expect(() => proToolsFillFrames(target)).toThrow()
})

it('only marks fully confirmed placements as used, excluding errors, retries and cancellation', () => {
  expect(isConfirmedPlacement({ message: 'Placed all channels', retryable: false })).toBe(true)
  for (const result of [
    undefined,
    { retryable: false },
    { message: 'Prepared only', retryable: true },
    { message: 'Partial', error: 'Second channel failed', retryable: false },
    { message: 'Cancelled', cancelled: true, retryable: false }
  ]) expect(isConfirmedPlacement(result)).toBe(false)
})
