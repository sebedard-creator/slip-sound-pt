import { expect, it } from 'vitest'
import { spectralColor, spectralPixels, spectralWeightDb } from './spectralDraw'
import { SPECTRAL_BINS, SPECTRAL_DYNAMIC_RANGE_DB } from '../../shared/spectral'

function hue(color: ArrayLike<number>): number {
  const [r, g, b] = Array.from(color).slice(0, 3)
  const max = Math.max(r, g, b), range = max - Math.min(r, g, b)
  if (!range) return 0
  return (((max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4) * 60) + 360) % 360
}

it('assigns hue to frequency, with red bass and dark-blue treble independently of level', () => {
  expect(spectralColor(0)).toEqual([239, 59, 53])
  expect(spectralColor(1)).toEqual([62, 89, 180])
  const magnitudes = new Uint8Array(SPECTRAL_BINS * 2)
  magnitudes[0] = 255; magnitudes[1] = 120
  magnitudes[(SPECTRAL_BINS - 1) * 2] = 255
  const data = { width: 2, height: SPECTRAL_BINS, magnitudes, minHz: 40, maxHz: 16000, sourceChannels: 2, start: 0, seconds: null }
  const pixels = spectralPixels(data)
  expect(Math.abs(hue(pixels.slice(0, 3)) - hue(spectralColor(1)))).toBeLessThan(1)
  expect(Array.from(pixels.slice(4, 7))).toEqual([62, 89, 180])
  expect(pixels[3]).toBe(255)
  expect(pixels[7]).toBeLessThan(5)
  expect(pixels[0]).toBeGreaterThan(pixels[4])
  expect(Math.abs(hue(pixels.slice((SPECTRAL_BINS - 1) * 8, (SPECTRAL_BINS - 1) * 8 + 3)) - hue(spectralColor(0)))).toBeLessThan(1)
  data.magnitudes.fill(0)
  expect(spectralPixels(data).every(value => value === 0)).toBe(true)
})

it('retains absolute frequency colors when the source Nyquist limit is below 16 kHz', () => {
  const data = { width: 1, height: SPECTRAL_BINS, minHz: 40, maxHz: 4000, sourceChannels: 1, start: 0, seconds: null,
    magnitudes: new Uint8Array(SPECTRAL_BINS).fill(255) }
  expect(Math.abs(hue(spectralPixels(data).slice(0, 3)) -
    hue(spectralColor(Math.log(4000 / 40) / Math.log(16000 / 40))))).toBeLessThan(1)
})

it('strongly separates dominant bands from 10/20/45 dB lower energy without changing cached magnitudes', () => {
  const data = { width: 3, height: SPECTRAL_BINS, minHz: 40, maxHz: 16000, sourceChannels: 2, start: 0, seconds: null,
    magnitudes: new Uint8Array(SPECTRAL_BINS * 3) }
  const level = (db: number): number => Math.max(0, Math.round(255 + db * 255 / SPECTRAL_DYNAMIC_RANGE_DB))
  data.magnitudes[20 * 3] = level(0)
  data.magnitudes[40 * 3] = level(-10)
  data.magnitudes[80 * 3] = level(-20)
  data.magnitudes[120 * 3] = level(-45)
  // A quieter passage retains its dominant band and the same local contrast.
  data.magnitudes[20 * 3 + 1] = level(-18)
  data.magnitudes[80 * 3 + 1] = level(-38)
  // A much quieter noise-only tail must not be promoted to full strength.
  data.magnitudes[20 * 3 + 2] = level(-65)
  const original = data.magnitudes.slice(), pixels = spectralPixels(data)
  const alpha = (row: number, column = 0): number => pixels[(row * 3 + column) * 4 + 3]
  expect(alpha(20)).toBe(255)
  expect(alpha(40)).toBeLessThan(150)
  expect(alpha(80)).toBeLessThan(45)
  expect(alpha(120)).toBe(0)
  expect(alpha(20, 1)).toBe(255)
  expect(alpha(80, 1)).toBeLessThan(45)
  expect(alpha(20, 2)).toBe(0)
  expect(data.magnitudes).toEqual(original)
})

it.each([[40, -34.5], [100, -19.1], [1000, 0], [3150, 1.2], [8000, -1.1], [16000, -6.7]])(
  'uses the conventional A-weighting response at %s Hz', (frequency, db) => {
    expect(spectralWeightDb(frequency)).toBeCloseTo(db, 0)
  }
)

it('lets audible mid/treble detail compete with strong bass without boosting extreme treble indiscriminately', () => {
  const data = { width: 1, height: SPECTRAL_BINS, minHz: 40, maxHz: 16000, sourceChannels: 2, start: 0, seconds: null,
    magnitudes: new Uint8Array(SPECTRAL_BINS) }
  const rowAt = (hz: number): number => Math.round((1 - Math.log(hz / 40) / Math.log(16000 / 40)) * (SPECTRAL_BINS - 1))
  const level = (db: number): number => Math.round(255 + db * 255 / SPECTRAL_DYNAMIC_RANGE_DB)
  data.magnitudes[rowAt(100)] = level(0)
  data.magnitudes[rowAt(3150)] = level(-15)
  data.magnitudes[rowAt(8000)] = level(-15)
  const original = data.magnitudes.slice(), pixels = spectralPixels(data)
  expect(pixels[rowAt(3150) * 4 + 3]).toBeGreaterThan(pixels[rowAt(100) * 4 + 3])
  expect(pixels[rowAt(8000) * 4 + 3]).toBeGreaterThan(pixels[rowAt(100) * 4 + 3])
  expect(data.magnitudes).toEqual(original)
  data.magnitudes.fill(0)
  data.magnitudes[rowAt(1000)] = level(0)
  data.magnitudes[rowAt(16000)] = level(0)
  const equalLevel = spectralPixels(data)
  expect(equalLevel[rowAt(16000) * 4 + 3]).toBeLessThan(equalLevel[rowAt(1000) * 4 + 3])
})

it('retains weak bass-only passages when weighted magnitudes fall below zero, while preserving digital silence', () => {
  const data = { width: 2, height: SPECTRAL_BINS, minHz: 40, maxHz: 16000, sourceChannels: 1, start: 0, seconds: null,
    magnitudes: new Uint8Array(SPECTRAL_BINS * 2) }
  data.magnitudes[(SPECTRAL_BINS - 1) * 2] = 20
  const pixels = spectralPixels(data)
  expect(pixels[((SPECTRAL_BINS - 1) * 2) * 4 + 3]).toBe(255)
  for (let row = 0; row < SPECTRAL_BINS; row++) expect(pixels[(row * 2 + 1) * 4 + 3]).toBe(0)
})
