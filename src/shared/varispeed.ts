// Varispeed links speed and pitch. Source regions always use original seconds.
export const MIN_VARISPEED = 0.01
export const MAX_VARISPEED = 3

export function validatePreservePitch(value: unknown = false): boolean {
  if (typeof value !== 'boolean') throw new Error('Choose Varispeed or Time Compress/Expand.')
  return value
}

export function validateVarispeed(value: unknown = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_VARISPEED || value > MAX_VARISPEED) {
    throw new Error('Varispeed must be between -99% and +200% (0.01 to 3 times normal speed)')
  }
  return value
}

export function varispeedLabel(rate: number): string {
  const percent = Math.round((validateVarispeed(rate) - 1) * 1000) / 10
  return `${percent > 0 ? '+' : ''}${percent}%`
}

export function varispeedSuffix(rate: number, preservePitch = false): string {
  return rate === 1 ? '' : `__${preservePitch ? 'tce' : 'vs'}${Number((rate * 100).toFixed(1))}`
}

// FFmpeg's asetrate accepts an integer sample rate. Keep duration checks in sync.
export function varispeedSampleRate(rate: number, sourceRate: number): number {
  validateVarispeed(rate)
  if (!Number.isSafeInteger(sourceRate) || sourceRate <= 0) throw new Error('Unknown source sample rate')
  return Math.max(1, Math.round(sourceRate * rate))
}

export function processingSampleRate(rate: number, sourceRate: number, preservePitch = false): number {
  const shifted = varispeedSampleRate(rate, sourceRate)
  return preservePitch ? sourceRate * rate : shifted
}

export function varispeedFilters(rate: number, sourceRate: number, outputRate: number): string[] {
  const shifted = varispeedSampleRate(rate, sourceRate)
  return rate === 1 ? [] : [`asetrate=${shifted}`, `aresample=${outputRate}`]
}
