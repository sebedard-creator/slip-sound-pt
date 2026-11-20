import { createSignal } from 'solid-js'
import type { ProToolsProgress } from '../../shared/proTools'

export interface ProToolsUiProgress extends ProToolsProgress {
  filename: string
  cancelling: boolean
}

const [progress, setProgress] = createSignal<ProToolsUiProgress | null>(null)
export { progress as proToolsProgress }
let active: { id: string; controller: AbortController; remoteStarted: boolean } | undefined

export function connectProToolsProgress(): () => void {
  return window.api.onProToolsProgress(update => {
    if (!active || update.operationId !== active.id) return
    if (active.controller.signal.aborted && update.phase !== 'cancelling') return
    setProgress(previous => previous && { ...previous, completed: undefined, total: undefined, unit: undefined, ...update })
  })
}

export const isProToolsCancelled = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError'

// This scope also covers the initial read-only target query before a backend transfer exists.
export async function runProToolsOperation<T>(filename: string, action: (operation: {
  id: string; signal: AbortSignal; remote: <R>(invoke: () => Promise<R>) => Promise<R>
}) => Promise<T>): Promise<T> {
  if (active) throw new Error('A Pro Tools operation is already running.')
  const operation = { id: crypto.randomUUID(), controller: new AbortController(), remoteStarted: false }
  active = operation
  setProgress({ operationId: operation.id, filename, phase: 'target', message: 'Reading the Pro Tools session and target…',
    canCancel: true, cancelling: false })
  try {
    const result = await action({ id: operation.id, signal: operation.controller.signal, remote: async invoke => {
      operation.controller.signal.throwIfAborted()
      operation.remoteStarted = true
      const value = await invoke()
      if (value && typeof value === 'object' && 'cancelled' in value && value.cancelled) {
        throw new DOMException('The Pro Tools operation was cancelled.', 'AbortError')
      }
      return value
    } })
    operation.controller.signal.throwIfAborted()
    if (result && typeof result === 'object' && 'cancelled' in result && result.cancelled) {
      throw new DOMException('The Pro Tools operation was cancelled.', 'AbortError')
    }
    return result
  } finally {
    if (active === operation) { active = undefined; setProgress(null) }
  }
}

export async function cancelProToolsOperation(): Promise<void> {
  const operation = active
  const current = progress()
  if (!operation || !current?.canCancel || current.cancelling) return
  setProgress(previous => previous && { ...previous, cancelling: true })
  try {
    const accepted = !operation.remoteStarted || await window.api.cancelProToolsOperation(operation.id)
    if (active !== operation) return
    if (accepted) {
      operation.controller.abort(new DOMException('The Pro Tools operation was cancelled.', 'AbortError'))
      setProgress(previous => previous && { ...previous, phase: 'cancelling', canCancel: false,
        completed: undefined, total: undefined, unit: undefined,
        message: 'Cancelling and removing incomplete media…' })
    } else {
      // A rejected late cancellation must not disguise an actual Pro Tools placement as cancelled.
      setProgress(previous => previous && { ...previous, phase: 'place', canCancel: false, cancelling: false,
        completed: undefined, total: undefined, unit: undefined,
        message: 'The final Pro Tools handoff has started. Waiting for confirmation…' })
    }
  } catch {
    if (active === operation) setProgress(previous => previous && { ...previous, cancelling: false,
      message: 'Cancellation could not be confirmed. Waiting for the current operation…' })
  }
}
