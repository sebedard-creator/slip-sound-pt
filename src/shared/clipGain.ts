export const MIN_CLIP_GAIN_DB = -144
export const MAX_CLIP_GAIN_DB = 36

export function validateClipGainDb(value: unknown = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < MIN_CLIP_GAIN_DB || value > MAX_CLIP_GAIN_DB) {
    throw new Error(`Clip Gain must be between ${MIN_CLIP_GAIN_DB} and +${MAX_CLIP_GAIN_DB} dB.`)
  }
  return value === 0 ? 0 : value
}

export function clipGainLabel(value = 0): string {
  const gain = validateClipGainDb(value)
  return `${gain > 0 ? '+' : ''}${gain} dB`
}
