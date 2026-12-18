import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { processTimeStretch } from './timeStretchPipeline'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
// This suite isolates process teardown; timeStretch.test.ts exercises the real DSP/FFmpeg.
vi.mock('signalsmith-stretch-js', () => ({
  createSignalsmithStretch: async () => ({
    createStreamProcessor: async () => ({
      latencyFrames: 0,
      process: (channels: Float32Array[]) => channels,
      flush: () => [new Float32Array(0)],
      dispose: () => {}
    }),
    dispose: () => {}
  })
}))

interface FakeChild extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: Mock<(signal?: string) => boolean>
}

function childFixture(decoder: boolean, mode: 'eof' | 'stubborn' | 'blocked'): FakeChild {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn<(signal?: string) => boolean>(() => true)
  })
  let closed = false
  const close = (code: number | null): void => {
    if (closed) return
    closed = true
    child.stdout.end()
    child.stderr.end()
    child.emit('close', code)
  }
  // Model POSIX blocking I/O: SIGTERM alone does not wake a read on an open pipe.
  child.kill.mockImplementation((signal) => {
    if (closed) return false
    if (signal === 'SIGKILL') setTimeout(() => close(null), 20)
    return true
  })
  if (!decoder && mode === 'eof') child.stdin.on('close', () => close(255))
  if (decoder && mode !== 'blocked')
    queueMicrotask(() => {
      child.stdout.end(Buffer.alloc(16 * 4))
      close(0)
    })
  return child
}

let mode: 'eof' | 'stubborn' | 'blocked'
let children: ReturnType<typeof childFixture>[]
const config = {
  ffmpeg: 'fixture',
  decodeArgs: [],
  encodeArgs: [],
  sampleRate: 48000,
  channels: 1,
  rate: 1,
  expectedInputFrames: 32,
  outputFrames: 32
}
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setImmediate(resolve))
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  children = []
  mode = 'eof'
  vi.mocked(spawn).mockImplementation(() => {
    const child = childFixture(children.length === 0, mode)
    children.push(child)
    return child as unknown as ReturnType<typeof spawn>
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('closes the encoder input on rejected source bounds so a blocked reader exits', async () => {
  await expect(processTimeStretch(config)).rejects.toThrow('outside')
  expect(children).toHaveLength(2)
  expect(children[1].stdin.destroyed).toBe(true)
  expect(children[1].kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  expect(vi.getTimerCount()).toBe(0)
})

it('escalates an unresponsive encoder and still waits for close before rejecting', async () => {
  mode = 'stubborn'
  const task = processTimeStretch(config),
    rejected = expect(task).rejects.toThrow('outside')
  let settled = false
  void task.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  await settle()
  expect(children[1].stdin.destroyed).toBe(true)
  await vi.advanceTimersByTimeAsync(999)
  expect(children[1].kill).not.toHaveBeenCalledWith('SIGKILL')
  await vi.advanceTimersByTimeAsync(1)
  expect(children[1].kill).toHaveBeenCalledWith('SIGKILL')
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(20)
  await rejected
  expect(settled).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['cancel', 'encoder error'])(
  'stops both blocked processes after %s, retaining the original failure',
  async (reason) => {
    mode = 'blocked'
    const controller = new AbortController(),
      failure = new Error(reason)
    const task = processTimeStretch(config, { signal: controller.signal })
    const rejected = expect(task).rejects.toBe(failure)
    let settled = false
    void task.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
    await settle()
    expect(children).toHaveLength(2)
    if (reason === 'cancel') controller.abort(failure)
    else children[1].emit('error', failure)
    await settle()
    for (const child of children) {
      expect(child.stdin.destroyed).toBe(true)
      expect(child.stdout.destroyed).toBe(true)
      expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    }
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    for (const child of children) expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(20)
    await rejected
    expect(settled).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  }
)
