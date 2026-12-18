import { processTimeStretch } from './timeStretchPipeline'
import type { TimeStretchRender } from '../shared/timeStretch'

if (!process.send) throw new Error('Time Compress/Expand requires its local parent process.')
const controller = new AbortController()
let started = false
process.on('disconnect', () => controller.abort(new Error('Audio preparation disconnected.')))
process.on('message', (message: { type: string; config?: TimeStretchRender }) => {
  if (message.type === 'cancel') {
    controller.abort(new Error('Audio preparation canceled.'))
    return
  }
  if (message.type !== 'render' || started || !message.config) return
  started = true
  void processTimeStretch(message.config, {
    signal: controller.signal,
    report: (progress) => {
      if (process.connected) process.send!({ type: 'progress', progress })
    }
  })
    .then(
      () => {
        if (process.connected) process.send!({ type: 'done' })
      },
      (error) => {
        if (process.connected)
          process.send!({
            type: 'error',
            error: error instanceof Error ? error.message : String(error)
          })
        process.exitCode = 1
      }
    )
    .finally(() => {
      if (process.connected) process.disconnect()
    })
})
process.send({ type: 'ready' })
