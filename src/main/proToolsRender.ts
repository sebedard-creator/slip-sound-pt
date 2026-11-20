import { spawn } from 'node:child_process'
import type { ProToolsWork } from './proToolsOperation'

// FFmpeg's progress pipe is independent of its error log and carries measured output time.
export function renderProToolsAudio(bin: string, args: string[], work: ProToolsWork = {}, total?: number): Promise<void> {
  work.signal?.throwIfAborted()
  work.report?.({ phase: 'render', message: 'Preparing audio…', completed: 0, total, unit: 'seconds' })
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-progress', 'pipe:1', '-nostats', ...args])
    let pending = ''
    let stderr = ''
    let failure: Error | undefined
    const cancel = () => { child.kill() }
    work.signal?.addEventListener('abort', cancel, { once: true })
    if (work.signal?.aborted) cancel()
    child.on('error', error => { failure = error })
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-256 * 1024) })
    child.stdout.on('data', (chunk: Buffer) => {
      pending += chunk.toString()
      for (;;) {
        const end = pending.indexOf('\n')
        if (end < 0) break
        const line = pending.slice(0, end).trim()
        pending = pending.slice(end + 1)
        if (line.startsWith('out_time_us=')) {
          const seconds = Number(line.slice(12)) / 1_000_000
          if (Number.isFinite(seconds) && seconds >= 0) work.report?.({ phase: 'render', message: 'Preparing audio…',
            completed: total === undefined ? seconds : Math.min(total, seconds), total, unit: 'seconds' })
        }
      }
    })
    // Wait for close after cancellation so cleanup cannot race a decoder still writing WAVs.
    child.on('close', code => {
      work.signal?.removeEventListener('abort', cancel)
      if (work.signal?.aborted) return reject(work.signal.reason)
      if (failure || code !== 0) return reject(failure ?? new Error(stderr.trim() || `FFmpeg exited ${code}`))
      if (total !== undefined) work.report?.({ phase: 'render', message: 'Preparing audio…', completed: total, total, unit: 'seconds' })
      resolve()
    })
  })
}
