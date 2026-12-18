import { expect, it } from 'vitest'
import { syncPointOutputOffset, validateSyncPoint } from './syncPoint'

it('converts source points to rendered offsets, including varispeed, resampling and trim rounding', () => {
  const point = { sample: 48000, sampleRate: 48000 }
  expect(syncPointOutputOffset(point, 48000, 0, 96000, 48000, 1, true)).toBe(48000)
  expect(syncPointOutputOffset(point, 48000, 24000, 96000, 96000, .5, true)).toBe(96000)
  expect(syncPointOutputOffset(point, 48000, 24000, 96000, 48000, .01, false)).toBe(2400000)
  const subSample = { sample: 2, sampleRate: 44100 }
  expect(syncPointOutputOffset(subSample, 44100, 1, 100, 48000, 1.333, true)).toBe(1)
  expect(syncPointOutputOffset(subSample, 44100, 1, 100, 48000, 1.333, false)).toBe(1)
  expect(syncPointOutputOffset({ sample: 0, sampleRate: 48000 }, 48000, 0, 10, 48000, 1, true)).toBe(0)
})

it('preserves the distinct full-media and trimmed-media rounding conventions', () => {
  const point = { sample: 3, sampleRate: 48000 }
  expect(syncPointOutputOffset(point, 48000, 1, 100, 48000, 2, true)).toBe(1)
  expect(syncPointOutputOffset(point, 48000, 1, 100, 48000, 2, false)).toBe(1)
  const other = { sample: 2, sampleRate: 48000 }
  expect(syncPointOutputOffset(other, 48000, 1, 100, 48000, 2, true)).toBe(0)
  expect(syncPointOutputOffset(other, 48000, 1, 100, 48000, 2, false)).toBe(1)
})

it('maps TCE offsets with the exact ratio rather than asetrate integer rounding', () => {
  const point = { sample: 441000, sampleRate: 44100 }
  expect(syncPointOutputOffset(point, 44100, 0, 882000, 48000, 1.333, true, true)).toBe(Math.round(480000 / 1.333))
})

it.each([-1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid source sample %s', sample => {
  expect(() => validateSyncPoint({ sample, sampleRate: 48000 })).toThrow('Invalid saved Sync Point')
})

it('rejects a changed source rate or a point outside the selected source region', () => {
  const point = { sample: 50, sampleRate: 48000 }
  expect(() => syncPointOutputOffset(point, 44100, 0, 100, 48000, 1, true)).toThrow('source rate changed')
  for (const [start, end] of [[51, 100], [0, 49]])
    expect(() => syncPointOutputOffset(point, 48000, start, end, 48000, 1, true)).toThrow('outside the selected audio')
})
