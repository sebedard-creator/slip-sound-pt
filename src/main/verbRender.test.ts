import { expect, it } from 'vitest'
import { impulse, presets, tailFrames } from '../shared/verb'
import { VerbRender } from './verbRender'

it.each(presets)('keeps both sides of %s distinct, folds to mono and renders a full impulse', async preset => {
  const ir = await impulse(preset, 48000, false)
  const mono = await impulse(preset, 48000, true)
  expect(mono).toHaveLength(1)
  expect(ir).toHaveLength(2)
  expect(ir[0].length).toBe(tailFrames(preset, 48000)+1)
  expect(ir[0].some((x,i)=> Math.abs(x-ir[1][i])>.001)).toBe(true)
  const render = new VerbRender(ir, 2)
  let cursor = 0, error = 0
  const write = async (data: Float32Array[]) => {
    for (let i = 0; i < data[0].length; i++, cursor++)
      for (let c = 0; c < 2; c++)
        error = Math.max(error, Math.abs(data[c][i] - (cursor === 0 ? 1 : ir[c][cursor])))
  }
  await render.push([Float32Array.of(1), Float32Array.of(1)], 1, write)
  await render.finish(write)
  expect(error).toBeLessThan(.000001)
  expect(cursor).toBe(ir[0].length)
})

it.each([4096, 9201])('matches direct convolution over %i frames and varying block sizes', async count => {
  const input = Float32Array.from({length:count}, (_,i)=> Math.sin(i*.06))
  const taps = [0, 1, 100, 4095, 4096, 4600]
  const ir = new Float32Array(4601)
  taps.forEach(i => { ir[i] = .125 })
  const render = new VerbRender([ir], 1)
  const values: number[] = []
  const write = async (data: Float32Array[]) => { values.push(...data[0]) }
  for (let i=0; i<count; i+=355) {
    const chunk = input.subarray(i,i+355)
    await render.push([chunk],chunk.length,write)
  }
  await render.finish(write)
  expect(values.length).toBe(count + ir.length - 1)
  expect(values.every((x,i)=> Math.abs(x - taps.reduce((y,k)=>y+(input[i-k]??0)*.125,input[i]??0))<.000001)).toBe(true)
})
