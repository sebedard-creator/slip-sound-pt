export const SPECTRAL_MIN_HZ = 40
export const SPECTRAL_MAX_HZ = 16000
export const SPECTRAL_BINS = 192
export const SPECTRAL_COLUMNS = 1024
export const SPECTRAL_HEADER_BYTES = 36
// SPC1 magnitudes encode a fixed 100 dB log range into unsigned bytes.
export const SPECTRAL_DYNAMIC_RANGE_DB = 100

export interface Spectrogram {
  width: number
  height: number
  minHz: number
  maxHz: number
  sourceChannels: number
  start: number
  seconds: number | null
  // Row-major logarithmic frequency bins: high frequencies at the top.
  magnitudes: Uint8Array
}

export function decodeSpectrogram(bytes: Uint8Array): Spectrogram {
  if (bytes.length < SPECTRAL_HEADER_BYTES || String.fromCharCode(...bytes.subarray(0, 4)) !== 'SPC1')
    throw new Error('Invalid spectral cache header')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint16(4, true), height = view.getUint16(6, true)
  const minHz = view.getFloat32(8, true), maxHz = view.getFloat32(12, true)
  const start = view.getFloat64(16, true), span = view.getFloat64(24, true)
  const sourceChannels = view.getUint16(32, true)
  if (width < 1 || width > SPECTRAL_COLUMNS || height !== SPECTRAL_BINS ||
      minHz !== SPECTRAL_MIN_HZ || !Number.isFinite(maxHz) || maxHz <= minHz || maxHz > SPECTRAL_MAX_HZ ||
      !Number.isFinite(start) || start < 0 || (!Number.isFinite(span) || (span !== -1 && span <= 0)) ||
      sourceChannels < 1 || sourceChannels > 32 || view.getUint16(34, true) !== 0 ||
      bytes.length !== SPECTRAL_HEADER_BYTES + width * height)
    throw new Error('Invalid spectral cache dimensions or bounds')
  return { width, height, minHz, maxHz, start, seconds: span === -1 ? null : span,
    sourceChannels, magnitudes: new Uint8Array(bytes.subarray(SPECTRAL_HEADER_BYTES)) }
}

export function encodeSpectrogram(data: Spectrogram): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(SPECTRAL_HEADER_BYTES + data.magnitudes.length)
  bytes.set([83, 80, 67, 49])
  const view = new DataView(bytes.buffer)
  view.setUint16(4, data.width, true); view.setUint16(6, data.height, true)
  view.setFloat32(8, data.minHz, true); view.setFloat32(12, data.maxHz, true)
  view.setFloat64(16, data.start, true); view.setFloat64(24, data.seconds ?? -1, true)
  view.setUint16(32, data.sourceChannels, true)
  bytes.set(data.magnitudes, SPECTRAL_HEADER_BYTES)
  decodeSpectrogram(bytes)
  return bytes
}

export function spectralFrequency(position: number, maxHz = SPECTRAL_MAX_HZ): number {
  return SPECTRAL_MIN_HZ * (maxHz / SPECTRAL_MIN_HZ) ** Math.max(0, Math.min(1, position))
}
