import { fork, type ForkOptions, type SpawnOptions } from 'node:child_process'
import { join } from 'node:path'
import { tailFrames } from '../shared/verb'
import type { TimeStretchRender } from '../shared/timeStretch'
import type { ProToolsWork } from './proToolsOperation'

export function renderTimeStretch(
  config: TimeStretchRender,
  work: ProToolsWork = {}
): Promise<void> {
  work.signal?.throwIfAborted()
  work.report?.({
    phase: 'render',
    message: config.verb ? 'Rendering VERB…' : config.phat ? 'Rendering PHAT…' : 'Time Compress/Expand…',
    completed: 0,
    total: config.outputFrames === undefined ? undefined : (config.outputFrames + (config.verb ? tailFrames(config.verb, config.sampleRate) : 0)) / config.sampleRate,
    unit: 'seconds'
  })
  return new Promise((resolve, reject) => {
    const options: ForkOptions & Pick<SpawnOptions, 'windowsHide'> = {
      execPath: process.execPath,
      execArgv: [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true
    }
    const child = fork(join(__dirname, 'timeStretchWorker.js'), [], options)
    let done = false,
      failure: Error | undefined,
      stderr = ''
    const cancel = (): void => {
      if (child.connected)
        child.send({ type: 'cancel' }, (error) => {
          if (error) child.disconnect()
        })
    }
    work.signal?.addEventListener('abort', cancel, { once: true })
    child.stderr?.on('data', (value) => {
      stderr = (stderr + value.toString()).slice(-4000)
    })
    child.on('error', (error) => {
      failure = error
    })
    child.on(
      'message',
      (message: {
        type?: string
        error?: string
        progress?: Parameters<NonNullable<ProToolsWork['report']>>[0]
      }) => {
        if (message.type === 'ready') {
          child.send({ type: 'render', config }, (error) => {
            if (error) {
              failure = error
              child.disconnect()
            }
          })
          if (work.signal?.aborted) cancel()
        } else if (message.type === 'progress' && message.progress) work.report?.(message.progress)
        else if (message.type === 'done') done = true
        else if (message.type === 'error')
          failure = new Error(message.error || 'Time Compress/Expand failed.')
      }
    )
    // Resolve only after the DSP worker and both FFmpeg writers have drained.
    child.on('close', (code) => {
      work.signal?.removeEventListener('abort', cancel)
      if (work.signal?.aborted) reject(work.signal.reason)
      else if (failure || !done || code !== 0)
        reject(failure ?? new Error(stderr || 'Time Compress/Expand process exited unexpectedly.'))
      else resolve()
    })
  })
}
