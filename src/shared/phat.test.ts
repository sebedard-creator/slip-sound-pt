import { expect, it } from 'vitest'
import { Phat } from './phat'

it('is transparent in bypass, ramps during playback and resets between sounds', () => {
  const dsp = new Phat(48000, false)
  const tone = new Float32Array(2048).fill(.17)
  const out = new Float32Array(tone.length)
  dsp.process([tone], [out])
  expect(out).toEqual(tone)
  dsp.enable(true)
  dsp.process([tone], [out])
  expect(Math.abs(out[0] - tone[0])).toBeLessThan(.004)
  expect(out[500]).toBeGreaterThan(.35)
  dsp.enable(false)
  dsp.process([tone], [out])
  expect(out.slice(400)).toEqual(tone.slice(400))
  dsp.enable(true)
  dsp.reset()
  dsp.process([new Float32Array(2048)], [out])
  expect(out.every(x => x === 0)).toBe(true)
})

it('keeps attacks, stereo polarity and silent channels, with bounded peaks', () => {
  const left = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * .04) * 1.2)
  const right = left.map(x => -x)
  const silent = new Float32Array(left.length)
  new Phat(48000).process([left, right, silent])
  expect(left.every((x, i) => Number.isFinite(x) && Math.abs(x) <= .971 && x === -right[i] && silent[i] === 0)).toBe(true)
  expect(Math.abs(left[38])).toBeGreaterThan(.65)
})
