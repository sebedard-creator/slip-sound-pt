import { expect, it } from 'vitest'
import { validateVarispeed, varispeedLabel, varispeedSampleRate } from './varispeed'

it('defines signed percentages relative to normal playback', () => {
  expect(validateVarispeed()).toBe(1)
  expect(varispeedLabel(0.01)).toBe('-99%')
  expect(varispeedLabel(1)).toBe('0%')
  expect(varispeedLabel(2)).toBe('+100%')
  expect(varispeedLabel(3)).toBe('+200%')
  expect(varispeedSampleRate(3, 48000)).toBe(144000)
  expect(varispeedSampleRate(1.333, 44100)).toBe(58785)
})

it.each([0, -0.01, 3.001, NaN, Infinity, null, '0.5'])('rejects an invalid speed at the shared boundary: %s', value => {
  expect(() => validateVarispeed(value)).toThrow('Varispeed')
})
