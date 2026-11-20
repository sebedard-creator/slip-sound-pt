import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { proToolsProgress, cancelProToolsOperation, type ProToolsUiProgress } from '../proToolsProgress'
import { formatTime } from '../waveformDraw'
import { ProgressBar } from './ui/ProgressBar'
import { Button } from './ui/Button'

function ProgressDialog(props: { progress: ProToolsUiProgress }) {
  let dialog: HTMLDivElement | undefined
  let cancel: HTMLButtonElement | undefined
  const [elapsed, setElapsed] = createSignal(0)
  const percent = () => props.progress.total && Number.isFinite(props.progress.total) &&
    props.progress.completed !== undefined && Number.isFinite(props.progress.completed)
    ? Math.min(100, Math.max(0, props.progress.completed / props.progress.total * 100)) : undefined
  const status = () => {
    const value = props.progress
    const measured = percent()
    if (value.unit === 'channels' && value.total !== undefined) return `${value.completed ?? 0}/${value.total} channels`
    if (value.unit === 'bytes' && value.total !== undefined) {
      return `${((value.completed ?? 0) / 1048576).toFixed(1)}/${(value.total / 1048576).toFixed(1)} MB · ${Math.floor(measured ?? 0)}%`
    }
    if (value.unit === 'seconds' && value.completed !== undefined) {
      return measured === undefined ? `${value.completed.toFixed(1)} s prepared` : `${Math.floor(measured)}%`
    }
    return measured === undefined ? 'Working…' : `${Math.floor(measured)}%`
  }
  onMount(() => {
    const previous = document.activeElement as HTMLElement | null
    if (props.progress.canCancel && !props.progress.cancelling) cancel?.focus()
    else dialog?.focus()
    const start = Date.now()
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    onCleanup(() => { clearInterval(timer); if (previous?.isConnected) previous.focus({ preventScroll: true }) })
  })
  createEffect(() => { if (!props.progress.canCancel || props.progress.cancelling) dialog?.focus({ preventScroll: true }) })
  return (
    <div class="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4"
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Escape') { event.preventDefault(); void cancelProToolsOperation() }
        if (event.key === 'Tab') {
          event.preventDefault()
          if (props.progress.canCancel && !props.progress.cancelling) cancel?.focus()
          else dialog?.focus()
        }
      }}>
      <div id="protools-operation-progress" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="protools-progress-title"
        tabIndex={-1} class="w-full max-w-[480px] bg-[var(--bg-panel)] border border-[var(--border-color)] rounded-[var(--ui-radius)] shadow-2xl p-4 flex flex-col gap-3 outline-none">
        <h2 id="protools-progress-title" class="font-semibold text-md">Pro Tools Transfer</h2>
        <p class="truncate text-[var(--text-muted)]" title={props.progress.filename}>{props.progress.filename}</p>
        <p role="status">{props.progress.message}</p>
        <div role="progressbar" aria-label={props.progress.message} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={percent()} aria-valuetext={status()}>
          <ProgressBar value={percent()} label="Current step" statusText={status()} />
        </div>
        <Show when={!props.progress.canCancel && !props.progress.cancelling}>
          <p class="text-sm text-[var(--text-muted)]">Cancel is unavailable during final verification and the Pro Tools handoff.</p>
        </Show>
        <div class="flex items-center justify-between gap-3">
          <span class="tabular-nums text-sm text-[var(--text-muted)]">Elapsed {formatTime(elapsed(), 0)}</span>
          <Button ref={cancel} disabled={!props.progress.canCancel || props.progress.cancelling}
            onClick={() => void cancelProToolsOperation()}>{props.progress.cancelling ? 'Cancelling…' : 'Cancel'}</Button>
        </div>
      </div>
    </div>
  )
}

export function ProToolsProgressModal() {
  return <Show when={proToolsProgress()}>{progress => <ProgressDialog progress={progress()} />}</Show>
}
