import { expect, it } from 'vitest'
import { EarProtectionDsp, EAR_PROTECTION_PEAK_CEILING } from './earProtectionDsp'

function tone(rate: number, seconds: number, frequency: number, amplitude: number): Float32Array {
  return Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / rate))
}
function render(input: Float32Array[], enabled = true, rate = 48000, block = 128): { output: Float32Array[]; dsp: EarProtectionDsp } {
  const dsp = new EarProtectionDsp(rate, input.length)
  dsp.setEnabled(enabled)
  const frames = input[0].length + dsp.delayFrames, output = input.map(() => new Float32Array(frames))
  for (let at = 0; at < frames; at += block) dsp.process(input.map(channel => channel.subarray(at, Math.min(input[0].length, at + block))),
    output.map(channel => channel.subarray(at, Math.min(frames, at + block))))
  return { output, dsp }
}
function peak(input: Float32Array): number { let value = 0; for (const sample of input) value = Math.max(value, Math.abs(sample)); return value }
function rms(input: Float32Array): number { let power = 0; for (const sample of input) power += sample * sample; return Math.sqrt(power / input.length) }

it('leaves quiet roomtone at its original level, with no automatic makeup gain or source mutation', () => {
  let state = 3
  const source = Float32Array.from({ length: 48000 }, () => { state = (Math.imul(state, 1664525) + 1013904223) | 0; return state / 2147483648 * .002 })
  const original = source.slice(), { output, dsp } = render([source])
  expect(output[0].subarray(dsp.delayFrames)).toEqual(original)
  expect(source).toEqual(original)
})

it.each([1, 2, 6, 8, 32])('bounds the first impulse and full-scale bursts on all %s linked channels', channels => {
  const input = Array.from({ length: channels }, (_, channel) => {
    const values = new Float32Array(2000)
    values[0] = (channel % 2 ? -1 : 1) * 2
    for (let frame = 500; frame < 1000; frame++) values[frame] = (channel % 2 ? -1 : 1) * 1.5
    return values
  })
  const { output, dsp } = render(input)
  for (const channel of output) expect(peak(channel)).toBeLessThanOrEqual(EAR_PROTECTION_PEAK_CEILING + 1e-7)
  expect(Math.abs(output[0][dsp.delayFrames])).toBeGreaterThan(0)
  if (channels > 1) expect(output[1].every((value, frame) => value === -output[0][frame])).toBe(true)
})

it('attenuates continuous loud sounds rather than merely clipping their sample peaks', () => {
  const input = tone(48000, 2, 1000, .4), { output, dsp } = render([input, input])
  expect(peak(input)).toBeLessThan(EAR_PROTECTION_PEAK_CEILING)
  expect(rms(output[0].subarray(48000 + dsp.delayFrames))).toBeLessThan(rms(input.subarray(48000)) * .65)
})

it('uses stronger presence-band attenuation while also controlling very low-frequency energy', () => {
  const lower = render([tone(48000, 2, 500, .2)]), presence = render([tone(48000, 2, 3000, .2)])
  expect(rms(presence.output[0].subarray(48000))).toBeLessThan(rms(lower.output[0].subarray(48000)) * .8)
  const bass = tone(48000, 2, 20, .8), protectedBass = render([bass])
  expect(rms(protectedBass.output[0].subarray(48000))).toBeLessThan(rms(bass.subarray(48000)) * .6)
})

it('retains every channel, relative levels and opposite-phase stereo with one shared gain', () => {
  const first = tone(48000, 1, 700, .7)
  const sources = Array.from({ length: 8 }, (_, channel) => first.map(value => value * (channel + 1) / 8 * (channel % 2 ? -1 : 1)))
  const { output } = render(sources)
  for (let channel = 0; channel < 8; channel++) {
    for (let frame = 400; frame < output[0].length; frame += 131)
      expect(output[channel][frame]).toBeCloseTo(output[0][frame] * (channel + 1) * (channel % 2 ? -1 : 1), 6)
  }
})

it('bypasses gain processing at OFF and stays sample-identical apart from the fixed lookahead delay', () => {
  const input = tone(48000, 1, 1800, 1.7), { output, dsp } = render([input], false)
  expect(output[0].subarray(dsp.delayFrames)).toEqual(input)
})

it('keeps protection active from the first sample of an ON transition and never amplifies on bypass', () => {
  const dsp = new EarProtectionDsp(48000, 2), input = [new Float32Array(128).fill(2), new Float32Array(128).fill(-1)], output = input.map(() => new Float32Array(128))
  for (let block = 0; block < 10; block++) dsp.process(input, output)
  dsp.setEnabled(true)
  dsp.process(input, output)
  for (const channel of output) expect(peak(channel)).toBeLessThanOrEqual(EAR_PROTECTION_PEAK_CEILING + 1e-7)
  dsp.setEnabled(false)
  for (let block = 0; block < 50; block++) dsp.process(input, output)
  expect(output[0]).toEqual(input[0]); expect(output[1]).toEqual(input[1])
})

it('handles arbitrary rendering block boundaries without introducing a seam', () => {
  const source = tone(48000, .8, 1700, .9)
  const a = render([source], true, 48000, 128), b = render([source], true, 48000, 97)
  expect(a.output[0]).toEqual(b.output[0])
})

it.each([8000, 44100, 96000, 192000])('keeps finite bounded output at %s Hz', rate => {
  const { output } = render([tone(rate, .2, Math.min(3000, rate / 4), 2)], true, rate)
  expect(output[0].every(Number.isFinite)).toBe(true)
  expect(peak(output[0])).toBeLessThanOrEqual(EAR_PROTECTION_PEAK_CEILING + 1e-7)
})

it('clears stale audio and detector history on clip/seek reset, and sanitizes non-finite samples', () => {
  const dsp = new EarProtectionDsp(48000, 1), out = [new Float32Array(128)]
  dsp.setEnabled(true); dsp.process([new Float32Array(128).fill(2)], out)
  dsp.reset()
  for (let block = 0; block < 4; block++) dsp.process([new Float32Array(128)], out)
  expect(peak(out[0])).toBe(0)
  const damaged = new Float32Array(128); damaged.set([NaN, Infinity, -Infinity, .1])
  for (let block = 0; block < 4; block++) dsp.process([damaged], out)
  expect(out[0].every(Number.isFinite)).toBe(true)
})

it('does not make a steady quiet bed breathe between repeated louder events', () => {
  const rate = 48000
  const source = Float32Array.from({ length: rate * 5 }, (_, i) =>
    (i / rate % 1 < .25 ? .45 : .02) * Math.sin(2 * Math.PI * 700 * i / rate))
  const { output, dsp } = render([source, source])
  let maximumDifferenceDb = 0
  for (let cycle = 1; cycle < 5; cycle++) {
    const gain = (time: number): number => {
      const at = Math.round(time * rate), end = at + Math.round(.08 * rate)
      return rms(output[0].subarray(at + dsp.delayFrames, end + dsp.delayFrames)) / rms(source.subarray(at, end))
    }
    maximumDifferenceDb = Math.max(maximumDifferenceDb, Math.abs(20 * Math.log10(gain(cycle + .85) / gain(cycle + .35))))
  }
  expect(maximumDifferenceDb).toBeLessThan(.5)
})

it('does not modulate a sustained bass tone once the listening level has settled', () => {
  const source = tone(48000, 2, 20, .8), { output, dsp } = render([source])
  let dot = 0, energy = 0
  for (let i = 48000; i < source.length; i++) { dot += source[i] * output[0][i + dsp.delayFrames]; energy += source[i] ** 2 }
  const gain = dot / energy
  let residual = 0, actual = 0
  for (let i = 48000; i < source.length; i++) {
    residual += (output[0][i + dsp.delayFrames] - source[i] * gain) ** 2
    actual += output[0][i + dsp.delayFrames] ** 2
  }
  expect(Math.sqrt(residual / actual)).toBeLessThan(.001)
})

it('retains the clip level over silence/seek flushes but starts a quiet new source at unity', () => {
  const loud = tone(48000, 1, 700, .8), { dsp } = render([loud])
  const quiet = tone(48000, .1, 700, .002)
  const processQuiet = (): Float32Array => {
    const out = new Float32Array(quiet.length + dsp.delayFrames)
    for (let at = 0; at < out.length; at += 128)
      dsp.process([quiet.subarray(at, Math.min(quiet.length, at + 128))], [out.subarray(at, Math.min(out.length, at + 128))])
    return out.subarray(dsp.delayFrames)
  }
  dsp.flush()
  const held = processQuiet()
  expect(rms(held) / rms(quiet)).toBeLessThan(.8)
  dsp.reset()
  expect(processQuiet()).toEqual(quiet)
})
