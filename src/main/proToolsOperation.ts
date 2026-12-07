import { isConfirmedPlacement, type ProToolsPlacement, type ProToolsProgress, type ProToolsProgressUpdate } from '../shared/proTools'

export interface ProToolsWork {
  signal?: AbortSignal
  report?: (update: ProToolsProgressUpdate) => void
}

// Cancellation ends at the handoff: an imported/placed clip must never be deleted or retried blindly.
export class ProToolsOperation implements ProToolsWork {
  private controller = new AbortController()
  private cancellable = true
  private lastPhase = ''
  private lastMessage = ''
  private lastTime = 0
  readonly signal = this.controller.signal

  constructor(readonly id: string, private send: (progress: ProToolsProgress) => void) {}

  report = (update: ProToolsProgressUpdate): void => {
    if (this.signal.aborted && update.phase !== 'cancelling') return
    const now = Date.now()
    if (update.phase === this.lastPhase && update.message === this.lastMessage && now - this.lastTime < 100 &&
        update.completed !== 0 && !(update.total !== undefined && update.completed === update.total)) return
    this.lastTime = now
    this.lastPhase = update.phase
    this.lastMessage = update.message
    this.send({ ...update, operationId: this.id, canCancel: this.cancellable && !this.signal.aborted })
  }

  cancel(): boolean {
    if (!this.cancellable) return false
    this.controller.abort()
    this.report({ phase: 'cancelling', message: 'Cancelling and removing incomplete media…' })
    return true
  }

  isCancellation(error: unknown): boolean {
    return this.signal.aborted && (error === this.signal.reason ||
      (error instanceof Error && error.name === 'AbortError'))
  }

  handoff(): void {
    this.signal.throwIfAborted()
    this.cancellable = false
    this.report({ phase: 'place', message: 'Handing media to Pro Tools…' })
  }

  prepareNext(placement: ProToolsPlacement): void {
    if (this.cancellable || !isConfirmedPlacement(placement)) throw new Error('Cannot continue an unconfirmed Pro Tools placement.')
    this.cancellable = true
  }
}
