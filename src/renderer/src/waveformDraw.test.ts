import { describe, expect, it } from 'vitest'
import { buildPeaks, waveformDisplayScale } from './waveformDraw'

describe('buildPeaks', () => {
  it('folds min/max per bucket across channels', () => {
    const a = new Float32Array([0.1, -0.2, 0.3, 0])
    const b = new Float32Array([-0.5, 0, 0, 0.9])
    const peaks = buildPeaks([a, b], 2)
    expect(Array.from(peaks.min)).toEqual([expect.closeTo(-0.5), expect.closeTo(0)])
    expect(Array.from(peaks.max)).toEqual([expect.closeTo(0.1), expect.closeTo(0.9)])
  })
})

describe('waveform display normalization', () => {
  it('makes quiet peaks visible without changing the cached data', () => {
    const channel = new Float32Array([0, 0.0001, 0.0002, 0.00005])
    const original = channel.slice()
    const scale = waveformDisplayScale([channel])
    expect(channel[2] * scale).toBeCloseTo(1)
    expect(channel[1] * scale).toBeCloseTo(0.5)
    expect(channel).toEqual(original)
  })

  it('uses the same scale for every channel and preserves their relative levels', () => {
    const channels = Array.from({ length: 8 }, (_, channel) => new Float32Array([(channel + 1) * 0.0001]))
    const scale = waveformDisplayScale(channels)
    channels.forEach((channel, index) => expect(channel[0] * scale).toBeCloseTo((index + 1) / 8))
  })

  it('handles empty and silent overviews without division by zero', () => {
    expect(waveformDisplayScale([])).toBe(1)
    expect(waveformDisplayScale([new Float32Array(100)])).toBe(1)
    expect(waveformDisplayScale([new Float32Array([NaN, Infinity])])).toBe(1)
  })

  it('keeps full-scale signals at their existing visual scale', () => {
    expect(waveformDisplayScale([new Float32Array([0.2, 1])])).toBe(1)
    expect(waveformDisplayScale([new Float32Array([2])])).toBe(1)
  })
})
