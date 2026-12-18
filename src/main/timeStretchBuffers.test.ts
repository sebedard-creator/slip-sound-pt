import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { timeStretchPlugin } from '../../build/timeStretchPlugin'

// Exercise the actual pinned processor's multi-buffer reader, substituting only
// the Web Audio/WASM host. This catches the overflow discovered in live playback.
it.each([
  { time: .75, dropped: false, expected: [0, 0, 0, 1, 2, 3, 4, 5] },
  { time: 1.5, dropped: false, expected: [4, 5, 6, 7, 8, 9, 10, 11] },
  { time: 1.5, dropped: true, expected: [4, 5, 6, 7, 8, 9, 10, 11] },
  { time: 2.5, dropped: false, expected: [12, 13, 14, 15, 0, 0, 0, 0] }
])('reads a bounded DSP window across queued buffers at $time seconds (dropped=$dropped)', ({ time, dropped, expected }) => {
  const file = resolve('node_modules/signalsmith-stretch-js/dist/worklet/SignalsmithStretch.mjs')
  const source = readFileSync(file, 'utf8')
  const transform = timeStretchPlugin().transform as (code: string, id: string) => { code: string }
  const { code } = transform(source, file)
  const start = code.indexOf('function registerWorkletProcessor(')
  const body = code.slice(start, code.indexOf('\n/**', start))
  let Processor!: { prototype: Record<string, unknown> }
  runInNewContext(`${body}\nregisterWorkletProcessor({}, 'test');`, {
    AudioWorkletProcessor: class {}, sampleRate: 8, currentTime: time,
    registerProcessor: (_name: string, value: typeof Processor) => { Processor = value }
  })
  const memory = new ArrayBuffer(128)
  const blocks = [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15]]
  const processor = Object.assign(Object.create(Processor.prototype), {
    wasmReady: true, channels: 2, timeMap: [{ active: true, input: 0, output: 0, rate: 1 }],
    inputLatencySeconds: 0, outputLatencySeconds: 0, bufferLength: 8, buffersIn: [0, 32], buffersOut: [64, 96],
    audioBuffersStart: dropped ? 4 : 0,
    audioBuffers: blocks.slice(dropped ? 1 : 0).map(block => [Float32Array.from(block), Float32Array.from(block, x => -x)]),
    timeIntervalCounter: 100, port: { postMessage: () => {} },
    wasmModule: { HEAP8: new Uint8Array(memory), _setTransposeSemitones: () => {}, _setFormantSemitones: () => {},
      _setFormantBase: () => {}, _seek: () => {}, _process: () => {} }
  })
  expect(processor.process([[]], [[new Float32Array(4), new Float32Array(4)]], {})).toBe(true)
  expect([...new Float32Array(memory, 0, 8)]).toEqual(expected)
  expect([...new Float32Array(memory, 32, 8)].map(x => x === 0 ? 0 : x)).toEqual(expected.map(x => x === 0 ? 0 : -x))
})
