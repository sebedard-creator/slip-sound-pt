import { SPECTRAL_DYNAMIC_RANGE_DB, SPECTRAL_MAX_HZ, SPECTRAL_MIN_HZ, type Spectrogram } from '../../shared/spectral'

const palette = [[239, 59, 53], [255, 140, 46], [242, 204, 77], [105, 184, 107], [44, 170, 184], [50, 94, 198], [62, 89, 180]]

// Standard A-weighting response, normalized near 1 kHz. This is a visual
// sensitivity approximation, not a calibrated or listener-specific loudness meter.
export function spectralWeightDb(frequency: number): number {
  if (!Number.isFinite(frequency) || frequency <= 0) throw new Error('Invalid spectral frequency')
  const squared = frequency * frequency
  const high = 12194 ** 2
  const response = high * squared * squared / ((squared + 20.6 ** 2) *
    Math.sqrt((squared + 107.7 ** 2) * (squared + 737.9 ** 2)) * (squared + high))
  return 20 * Math.log10(response) + 2
}

export function spectralColor(position: number): [number, number, number] {
  const value = Math.max(0, Math.min(1, position)) * (palette.length - 1)
  const index = Math.min(palette.length - 2, Math.floor(value)), fraction = value - index
  return palette[index].map((channel, i) => Math.round(channel * (1 - fraction) + palette[index + 1][i] * fraction)) as [number, number, number]
}

export function spectralPixels(data: Spectrogram): Uint8ClampedArray<ArrayBuffer> {
  const pixels = new Uint8ClampedArray(data.width * data.height * 4)
  const columnPeaks = new Float32Array(data.width).fill(-Infinity)
  const weights = new Float32Array(data.height)
  const bytesPerDb = 255 / SPECTRAL_DYNAMIC_RANGE_DB
  let peak = -Infinity
  for (let row = 0; row < data.height; row++) {
    const frequency = data.minHz * (data.maxHz / data.minHz) ** (1 - row / (data.height - 1))
    weights[row] = spectralWeightDb(frequency) * bytesPerDb
    for (let column = 0; column < data.width; column++) {
      const raw = data.magnitudes[row * data.width + column]
      if (!raw) continue
      const value = raw + weights[row]
      peak = Math.max(peak, value)
      columnPeaks[column] = Math.max(columnPeaks[column], value)
    }
  }
  if (!Number.isFinite(peak)) return pixels
  // Local dominance follows quieter passages, but cannot normalize an arbitrarily
  // faint noise tail into a full-strength spectrum. Levels remain display-only.
  const referenceFloor = peak - 24 * bytesPerDb
  for (let row = 0; row < data.height; row++) {
    const color = spectralColor((1 - row / (data.height - 1)) *
      Math.log(data.maxHz / data.minHz) / Math.log(SPECTRAL_MAX_HZ / SPECTRAL_MIN_HZ))
    for (let x = 0; x < data.width; x++) {
      const index = row * data.width + x, offset = index * 4
      const raw = data.magnitudes[index]
      if (!raw) continue
      const value = raw + weights[row]
      const reference = Math.max(columnPeaks[x], referenceFloor)
      const strength = Math.max(0, Math.min(1, 1 + (value - reference) / (36 * bytesPerDb)))
      if (!strength) continue
      // A steep opacity curve suppresses secondary bands. Only the strongest
      // 9 dB receive a small highlight; no blur spreads energy into other bins.
      const highlight = Math.max(0, (strength - 0.75) / 0.25) ** 2 * 0.18
      pixels[offset] = Math.round(color[0] + (255 - color[0]) * highlight)
      pixels[offset + 1] = Math.round(color[1] + (255 - color[1]) * highlight)
      pixels[offset + 2] = Math.round(color[2] + (255 - color[2]) * highlight)
      pixels[offset + 3] = Math.round(255 * strength ** 3)
    }
  }
  return pixels
}

export interface SpectralLayer { data: Spectrogram; canvas: HTMLCanvasElement }
export function spectralLayer(data: Spectrogram): SpectralLayer {
  const canvas = document.createElement('canvas')
  canvas.width = data.width; canvas.height = data.height
  canvas.getContext('2d')?.putImageData(new ImageData(spectralPixels(data), data.width, data.height), 0, 0)
  return { data, canvas }
}
