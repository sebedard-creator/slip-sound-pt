export function validateSumToMono(value: unknown = false): boolean {
  if (typeof value !== 'boolean') throw new Error('Sum to Mono must be enabled or disabled')
  return value
}

// Averaging protects against clipping even when every channel is correlated.
export function monoMixGain(channels: number): number {
  if (!Number.isSafeInteger(channels) || channels < 1 || channels > 32) {
    throw new Error('Sum to Mono requires 1 to 32 source channels')
  }
  return 1 / channels
}

export function monoFilters(channels: number): string[] {
  monoMixGain(channels)
  // '<' normalizes the coefficient sum to one. Include every channel, including LFE.
  return channels === 1 ? [] : [`pan=mono|c0<${Array.from({ length: channels }, (_, i) => `c${i}`).join('+')}`]
}
