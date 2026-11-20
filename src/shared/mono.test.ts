import { expect, it } from 'vitest'
import { monoMixGain, validateSumToMono } from './mono'

it('starts disabled and uses equal 1/N weights to protect correlated channels', () => {
  expect(validateSumToMono()).toBe(false)
  expect(validateSumToMono(true)).toBe(true)
  expect(monoMixGain(1)).toBe(1)
  expect(20 * Math.log10(monoMixGain(2))).toBeCloseTo(-6.0206, 4)
  expect(20 * Math.log10(monoMixGain(8))).toBeCloseTo(-18.0618, 4)
})

it.each([null, 0, 1, 'false', 'true'])('rejects a non-boolean mono request: %s', value => {
  expect(() => validateSumToMono(value)).toThrow('Sum to Mono')
})

it.each([0, -1, 1.5, 33, NaN])('rejects an invalid source channel count: %s', channels => {
  expect(() => monoMixGain(channels)).toThrow('source channels')
})
