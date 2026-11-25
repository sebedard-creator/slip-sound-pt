import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ProToolsPlacement, ProToolsTarget } from '../shared/proTools'
import type { ProToolsWork } from './proToolsOperation'

export type SpotHelperResult = ProToolsPlacement & {
  target?: ProToolsTarget
  sessionPath?: string
  directSpot?: boolean
}
interface Active {
  id: number
  work?: ProToolsWork
  resolve: (result: SpotHelperResult) => void
  reject: (error: Error) => void
  release: () => void
  timer: ReturnType<typeof setTimeout>
}

// A single sequential helper owns its PTSL connection. Never replay a failed
// placement, or kill one merely because its response took longer than expected.
export class ProToolsBridge {
  private child?: ChildProcessWithoutNullStreams
  private active?: Active
  private queue = Promise.resolve()
  private sequence = 0
  private closed = false

  constructor(private readonly executable: string, private readonly helper: string) {}

  call(args: string[], timeout = 90000, work?: ProToolsWork): Promise<SpotHelperResult> {
    return new Promise((resolve, reject) => {
      this.queue = this.queue.catch(() => {}).then(() => this.send(args, timeout, work, resolve, reject))
    })
  }

  private send(args: string[], timeout: number, work: ProToolsWork | undefined,
    resolve: Active['resolve'], reject: Active['reject']): Promise<void> {
    if (this.closed) { reject(new Error('The Pro Tools helper has closed.')); return Promise.resolve() }
    try { if (!this.child) this.start() }
    catch (error) { reject(error instanceof Error ? error : new Error(String(error))); return Promise.resolve() }
    const child = this.child!
    return new Promise(release => {
      const id = ++this.sequence
      const timer = setTimeout(() => {
        reject(new Error('Pro Tools helper timed out. Placement status may be unknown.'))
        if (['--session', '--session-path', '--capabilities'].includes(args[0])) child.kill()
        // A mutating request retains the queue until its reply or process exit.
      }, timeout)
      this.active = { id, work, resolve, reject, release, timer }
      child.stdin.write(JSON.stringify({ id, args }) + '\n', error => {
        if (error && this.active?.id === id) {
          reject(error)
          child.stdin.end()
        }
      })
    })
  }

  private start(): void {
    const child = this.child = spawn(this.executable, [this.helper, '--serve'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'pipe', windowsHide: true
    })
    let stdout = '', stderr = ''
    const fail = (error: Error): void => {
      if (this.child !== child) return
      this.child = undefined
      const active = this.active
      this.active = undefined
      if (active) { clearTimeout(active.timer); active.reject(error); active.release() }
    }
    child.on('error', fail)
    child.stdin.on('error', error => {
      if (this.child === child) this.active?.reject(error)
    })
    child.on('close', (code, signal) => fail(new Error(`Pro Tools helper stopped (${signal ?? code}). A placement was not retried.`)))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > 4 * 1024 * 1024) {
        this.active?.reject(new Error('Pro Tools helper returned an oversized response.'))
        child.stdin.end()
        return
      }
      for (;;) {
        const end = stdout.indexOf('\n')
        if (end < 0) break
        const line = stdout.slice(0, end); stdout = stdout.slice(end + 1)
        try {
          const reply = JSON.parse(line)
          const active = this.active
          if (!active || reply.id !== active.id || !reply.result || typeof reply.result !== 'object')
            throw new Error('Unexpected Pro Tools helper response.')
          this.active = undefined
          clearTimeout(active.timer)
          active.resolve(reply.result)
          active.release()
        } catch (cause) {
          this.active?.reject(new Error('Invalid Pro Tools helper response. Check the timeline before retrying.', { cause }))
          child.stdin.end()
        }
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-65536)
      for (;;) {
        const end = stderr.indexOf('\n')
        if (end < 0) break
        const line = stderr.slice(0, end); stderr = stderr.slice(end + 1)
        if (!line.startsWith('SLIP_SOUND_PROGRESS ')) continue
        try {
          const update = JSON.parse(line.slice(20))
          if (this.active && update.requestId === this.active.id && ['verify', 'place'].includes(update.phase) &&
            typeof update.message === 'string') this.active.work?.report?.(update)
        } catch { /* Ignore diagnostics that are not valid progress records. */ }
      }
    })
  }

  close(): void {
    this.closed = true
    // EOF lets the helper finish an in-flight native Spot before closing PTSL.
    this.child?.stdin.end()
  }
}
