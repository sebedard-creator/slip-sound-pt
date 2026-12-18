export const presets = ['small', 'med', 'long'] as const
export type Verb = typeof presets[number]
export function isVerb(value: unknown): value is Verb {
  return presets.some(preset => value === preset)
}
const duration = { small: .65, med: 1.8, long: 9 }
const wet = { small: .22, med: .31, long: .40 }
export const tailFrames = (preset: Verb, rate: number): number => Math.round(duration[preset] * rate) - 1

// Both engines consume identical impulse samples. Only load the selected room.
export async function impulse(preset: Verb, rate: number, mono: boolean): Promise<Float32Array[]> {
  const module = preset === 'small' ? await import('./verbIR/small.txt?raw')
    : preset === 'med' ? await import('./verbIR/med.txt?raw') : await import('./verbIR/long.txt?raw')
  const bytes = atob(module.default)
  const count = bytes.length / 6
  if (count !== tailFrames(preset, 48000) + 1) throw new Error('Invalid VERB impulse length.')
  const read = (i: number): number =>
    ((bytes.charCodeAt(i) | bytes.charCodeAt(i+1) << 8 | bytes.charCodeAt(i+2) << 16) << 8) / 2147483648
  const source = Array.from({ length: mono ? 1 : 2 }, () => new Float32Array(count))
  for (let i = 0; i < count; i++) {
    const l = read(6*i), r = read(6*i+3)
    source[0][i] = mono ? (l+r)*.5 : l
    if (!mono) source[1][i] = r
  }
  const frames = tailFrames(preset, rate) + 1
  let energy = 0
  const result = source.map(channel => {
    const ir = new Float32Array(frames)
    for (let i = 0; i < frames; i++) {
      const pos = i * 48000 / rate, index = Math.floor(pos), t = pos - index
      ir[i] = channel[index] * (1-t) + (channel[index+1] ?? 0) * t
      energy += ir[i] ** 2
    }
    return ir
  })
  const gain = wet[preset] * Math.sqrt(result.length * 48000 / (rate * energy))
  for (const channel of result) for (let i = 0; i < frames; i++) channel[i] *= gain
  return result
}
