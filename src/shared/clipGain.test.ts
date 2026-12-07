import { expect, it } from 'vitest'
import { clipGainLabel, validateClipGainDb } from './clipGain'

it('uses unity for old macros/requests and preserves the numeric gain used in rendering and identity', () => {
  expect(validateClipGainDb()).toBe(0)
  expect(Object.is(validateClipGainDb(-0), 0)).toBe(true)
  for (const gain of [-144, -12.5, 0, 6.1, 36]) expect(validateClipGainDb(gain)).toBe(gain)
  expect(clipGainLabel()).toBe('0 dB')
  expect(clipGainLabel(-12.5)).toBe('-12.5 dB')
  expect(clipGainLabel(6.1)).toBe('+6.1 dB')
})

it.each([-144.1, 36.1, NaN, Infinity, -Infinity, '6', null, true, {}])('rejects invalid Clip Gain %s', gain => {
  expect(() => validateClipGainDb(gain)).toThrow('Clip Gain')
})
