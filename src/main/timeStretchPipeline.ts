import { impulse, tailFrames } from '../shared/verb'
import { VerbRender } from './verbRender'
import { Phat } from '../shared/phat'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { validateVarispeed } from '../shared/varispeed'
import type { TimeStretchRender } from '../shared/timeStretch'
import type { ProToolsWork } from './proToolsOperation'
import type { SignalsmithStretchStreamProcessor } from 'signalsmith-stretch-js'

interface Stage {
  processor: SignalsmithStretchStreamProcessor
  ratio: number
  skip: number
  input: number
  written: number
}
interface ChildState {
  closed: boolean
  stopping: boolean
  force?: ReturnType<typeof setTimeout>
}
const BLOCK = 512

// Decode and encode remain FFmpeg's responsibility. The same local Signalsmith DSP
// used for audition processes bounded planar PCM blocks here, outside Electron's UI.
export async function processTimeStretch(
  config: TimeStretchRender,
  work: ProToolsWork = {}
): Promise<void> {
  const rate = validateVarispeed(config.rate)
  if (
    !Number.isInteger(config.channels) ||
    config.channels < 1 ||
    config.channels > 32 ||
    !Number.isSafeInteger(config.sampleRate) ||
    config.sampleRate < 1000 ||
    config.sampleRate > 768000 ||
    (config.outputFrames !== undefined &&
      (!Number.isSafeInteger(config.outputFrames) || config.outputFrames <= 0))
  )
    throw new Error('Invalid Time Compress/Expand format.')
  work.signal?.throwIfAborted()
  const controller = new AbortController(),
    signal = controller.signal
  const abort = (): void =>
    controller.abort(work.signal?.reason ?? new Error('Time Compress/Expand canceled.'))
  work.signal?.addEventListener('abort', abort, { once: true })
  let decoder: ReturnType<typeof spawn> | undefined, encoder: ReturnType<typeof spawn> | undefined
  let decoderDone: Promise<void> | undefined, encoderDone: Promise<void> | undefined
  const stages: Stage[] = []
  let engine:
    | Awaited<ReturnType<(typeof import('signalsmith-stretch-js'))['createSignalsmithStretch']>>
    | undefined
  let outputFrames = 0,
    inputFrames = 0,
    finalFrames = config.outputFrames,
    last = 0
  const timer = setTimeout(
    () => controller.abort(new Error('Time Compress/Expand processing stalled.')),
    60000
  )
  const children = new Map<ReturnType<typeof spawn>, ChildState>()
  const stop = (): void => {
    for (const [child, state] of children) {
      if (state.closed || state.stopping) continue
      state.stopping = true
      // On POSIX, FFmpeg can remain blocked reading pipe:0 after SIGTERM.
      // Close both directions before signalling; abandoned PCM is never published.
      child.stdin?.destroy()
      child.stdout?.destroy()
      child.kill('SIGTERM')
      if (!state.closed)
        state.force = setTimeout(() => {
          if (!state.closed) child.kill('SIGKILL')
        }, 1000)
    }
  }
  signal.addEventListener('abort', stop)
  const completion = (child: ReturnType<typeof spawn>, label: string): Promise<void> => {
    const state: ChildState = { closed: false, stopping: false }
    children.set(child, state)
    let stderr = ''
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-16384)
    })
    const task = new Promise<void>((resolve, reject) => {
      let failure: Error | undefined
      child.once('error', (error) => {
        failure = error
        controller.abort(error)
      })
      child.once('close', (code) => {
        state.closed = true
        clearTimeout(state.force)
        if (failure || code !== 0)
          reject(failure ?? new Error(stderr.trim() || `${label} exited ${code}.`))
        else resolve()
      })
    })
    void task.catch((error) => controller.abort(error))
    return task
  }
  try {
    const phat = config.phat ? new Phat(config.sampleRate) : undefined
    const verb = config.verb ? new VerbRender(await impulse(config.verb, config.sampleRate, config.channels === 1), config.channels) : undefined
    if ((!phat && !verb) || rate !== 1) {
      const { createSignalsmithStretch } = await import('signalsmith-stretch-js')
      engine = await createSignalsmithStretch()
      signal.throwIfAborted()
      let ratio = 1 / rate
      const ratios: number[] = []
      while (ratio > 50) {
        ratios.push(50)
        ratio /= 50
      }
      ratios.push(ratio)
      for (const factor of ratios) {
        const processor = await engine.createStreamProcessor({
          sampleRate: config.sampleRate,
          channels: config.channels,
          timeRatio: factor,
          pitchScale: 1,
          quality: 'balanced',
          maxBlockSize: BLOCK
        })
        stages.push({ processor, ratio: factor, skip: processor.latencyFrames, input: 0, written: 0 })
      }
    }
    signal.throwIfAborted()
    decoder = spawn(config.ffmpeg, config.decodeArgs, { windowsHide: true })
    decoderDone = completion(decoder, 'Source decoder')
    encoder = spawn(config.ffmpeg, config.encodeArgs, { windowsHide: true })
    encoderDone = completion(encoder, 'WAV encoder')
    encoder.stdin!.on('error', (error) => controller.abort(error))
    encoder.stdout?.resume()
    let encoded = 0
    const encode = async (channels: Float32Array[]): Promise<void> => {
      signal.throwIfAborted()
      const frames = channels[0].length
      const bytes = Buffer.allocUnsafe(frames * config.channels * 4)
      for (let frame = 0; frame < frames; frame++)
        for (let channel = 0; channel < config.channels; channel++) {
          const value = channels[channel][frame]
          if (!Number.isFinite(value))
            throw new Error('Time Compress/Expand generated invalid audio samples.')
          bytes.writeFloatLE(value, (frame * config.channels + channel) * 4)
        }
      if (!encoder!.stdin!.write(bytes)) await once(encoder!.stdin!, 'drain', { signal })
      encoded += frames
      timer.refresh()
      if (Date.now() - last >= 100) {
        last = Date.now()
        work.report?.({
          phase: 'render',
          message: config.verb ? 'Rendering VERB…' : config.phat ? 'Rendering PHAT…' : 'Time Compress/Expand…',
          completed: encoded / config.sampleRate,
          total:
            config.outputFrames === undefined ? undefined : (config.outputFrames + (config.verb ? tailFrames(config.verb, config.sampleRate) : 0)) / config.sampleRate,
          unit: 'seconds'
        })
      }
    }
    const write = async (channels: Float32Array[]): Promise<void> => {
      signal.throwIfAborted()
      const frames = Math.min(channels[0].length,
        finalFrames === undefined ? Infinity : Math.max(0, finalFrames - outputFrames))
      if (!frames) return
      phat?.process(channels)
      if (verb) await verb.push(channels, frames, encode)
      else await encode(frames === channels[0].length ? channels : channels.map(ch => ch.subarray(0, frames)))
      outputFrames += frames
    }
    const emit = async (
      index: number,
      channels: Float32Array[],
      flushing = false
    ): Promise<void> => {
      const stage = stages[index]
      const skip = Math.min(stage.skip, channels[0].length)
      stage.skip -= skip
      const available = channels[0].length - skip
      const frames = flushing
        ? Math.min(available, Math.max(0, Math.round(stage.input * stage.ratio) - stage.written))
        : available
      if (!frames) return
      const samples = channels.map((channel) => channel.subarray(skip, skip + frames))
      stage.written += frames
      if (index + 1 === stages.length) await write(samples)
      else await feed(index + 1, samples)
    }
    const feed = async (index: number, channels: Float32Array[]): Promise<void> => {
      for (let start = 0; start < channels[0].length; start += BLOCK) {
        signal.throwIfAborted()
        const chunk = channels.map((channel) =>
          channel.subarray(start, Math.min(channels[0].length, start + BLOCK))
        )
        stages[index].input += chunk[0].length
        await emit(index, stages[index].processor.process(chunk))
        timer.refresh()
      }
    }
    const frameBytes = config.channels * 4,
      blockBytes = BLOCK * frameBytes
    let pending = Buffer.alloc(0)
    const consume = async (bytes: Buffer): Promise<void> => {
      if (bytes.length % frameBytes) throw new Error('Incomplete decoded audio frame.')
      const frames = bytes.length / frameBytes
      const channels = Array.from({ length: config.channels }, () => new Float32Array(frames))
      for (let frame = 0; frame < frames; frame++)
        for (let channel = 0; channel < config.channels; channel++) {
          const value = bytes.readFloatLE((frame * config.channels + channel) * 4)
          if (!Number.isFinite(value)) throw new Error('Source audio contains invalid samples.')
          channels[channel][frame] = value
        }
      inputFrames += frames
      if (stages.length) await feed(0, channels)
      else await write(channels)
    }
    for await (const chunk of decoder.stdout!) {
      signal.throwIfAborted()
      timer.refresh()
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
      let offset = 0
      while (pending.length - offset >= blockBytes) {
        await consume(pending.subarray(offset, offset + blockBytes))
        offset += blockBytes
      }
      pending = Buffer.from(pending.subarray(offset))
    }
    if (pending.length) await consume(pending)
    await decoderDone
    signal.throwIfAborted()
    if (
      !inputFrames ||
      (config.expectedInputFrames !== undefined &&
        Math.abs(inputFrames - config.expectedInputFrames) > 1)
    )
      throw new Error('The source region is outside the available audio.')
    finalFrames ??= Math.max(1, Math.round(inputFrames / rate))
    for (let index = 0; index < stages.length; index++)
      await emit(index, stages[index].processor.flush(), true)
    // Resampling can round one input frame; compensate only that bounded rounding difference.
    const missing = finalFrames - outputFrames
    if (missing > Math.ceil(1 / rate) + 2)
      throw new Error('Time Compress/Expand produced an incomplete output.')
    if (missing > 0)
      await write(Array.from({ length: config.channels }, () => new Float32Array(missing)))
    await verb?.finish(encode)
    encoder.stdin!.end()
    await encoderDone
    signal.throwIfAborted()
    if (outputFrames !== finalFrames)
      throw new Error('Time Compress/Expand output duration changed.')
  } catch (error) {
    controller.abort(error)
    throw work.signal?.aborted ? work.signal.reason : (signal.reason ?? error)
  } finally {
    clearTimeout(timer)
    work.signal?.removeEventListener('abort', abort)
    signal.removeEventListener('abort', stop)
    stop()
    await Promise.allSettled([decoderDone, encoderDone].filter(Boolean))
    for (const stage of stages) stage.processor.dispose()
    engine?.dispose()
  }
}
