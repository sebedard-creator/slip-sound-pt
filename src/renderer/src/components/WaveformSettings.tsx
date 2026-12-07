import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { CatalogScanProgress } from '../../../shared/catalogScan'
import type { WaveformPreparationSettings, WaveformPreparationStatus } from '../../../shared/waveform'
import { Button } from './ui/Button'
import { ProgressBar } from './ui/ProgressBar'

export default function WaveformSettings(): JSX.Element {
  const [settings, setSettings] = createSignal<WaveformPreparationSettings>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal('')
  let alive = true, latest: WaveformPreparationStatus | undefined
  const status = (): WaveformPreparationStatus | null => settings()?.status ?? null
  const scan = (): CatalogScanProgress | undefined => status()?.scan
  const running = (): boolean => pending() || (!!status() && status()!.phase !== 'idle')
  const number = (value: number | undefined): string => (value ?? 0).toLocaleString()
  function update(value: WaveformPreparationStatus): void {
    latest = value
    setSettings(current => current?.library === value.library ? { ...current, status: value } : current)
  }
  onMount(() => {
    onCleanup(window.api.onWaveformPreparationProgress(update))
    void window.api.getWaveformPreparationSettings().then(value => {
      if (alive) setSettings({ ...value, status: latest?.library === value.library ? latest : value.status })
    }).catch(cause => { if (alive) setError(String(cause)) })
  })
  onCleanup(() => { alive = false })

  async function start(): Promise<void> {
    if (running()) return
    setPending(true); setError('')
    try { const value = await window.api.prepareCatalogWaveforms(); if (alive) update(value) }
    catch (cause) { if (alive) setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (alive) setPending(false) }
  }

  return <section id="settings-section-waveforms" aria-labelledby="settings-waveforms-title" class="flex min-w-0 flex-col gap-4">
    <h3 id="settings-waveforms-title" class="font-semibold">Waveforms</h3>
    <p class="text-sm text-[var(--text-muted)]">Prepare compact waveform overviews for faster browsing. Existing cached overviews are reused; audio files are never modified.</p>
    <Show when={settings()} fallback={<p role="status">Loading waveform settings…</p>}>
      <Show when={settings()!.library} fallback={<p>Open a Local library to prepare its waveforms.</p>}>
        <p class="break-words text-sm"><strong>Active library:</strong> {settings()!.library}</p>
        <div class="flex flex-wrap gap-2">
          <Button id="settings-waveforms-start" variant="primary" disabled={running() || !settings()!.online} onClick={() => void start()}>
            {scan() ? scan()!.complete ? 'Update waveforms' : 'Resume preparation' : 'Prepare all waveforms'}
          </Button>
          <Show when={running()}><Button id="settings-waveforms-stop" disabled={status()?.phase === 'stopping'}
            onClick={() => { void window.api.stopWaveformPreparation().catch(cause => { if (alive) setError(String(cause)) }) }}>
            {status()?.phase === 'stopping' ? 'Stopping…' : 'Stop preparation'}
          </Button></Show>
        </div>
        <Show when={!settings()!.online}><p class="text-sm text-amber-200">Connect the library drive to prepare or resume. Saved overviews and progress are retained.</p></Show>
        <Show when={scan()}>
          <div role="progressbar" aria-label="Waveform preparation" aria-valuemin={0} aria-valuemax={Math.max(1, scan()!.total)} aria-valuenow={scan()!.done}>
            <ProgressBar label="Sounds checked · this pass" value={scan()!.total ? 100 * scan()!.done / scan()!.total : 100}
              statusText={`${number(scan()!.done)} / ${number(scan()!.total)} · ${scan()!.total ? Math.floor(100 * scan()!.done / scan()!.total) : 100}%`} />
          </div>
          <dl id="settings-waveforms-counts" class="grid grid-cols-2 gap-3 rounded border border-[var(--border-color)] p-3 text-sm sm:grid-cols-4">
            <div><dt class="text-[var(--text-muted)]">Generated</dt><dd class="font-semibold tabular-nums">{number(scan()!.done - scan()!.reused - scan()!.failed)}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Reused</dt><dd class="font-semibold tabular-nums">{number(scan()!.reused)}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Remaining</dt><dd class="font-semibold tabular-nums">{number(Math.max(0, scan()!.total - scan()!.done))}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Failed</dt><dd class="font-semibold tabular-nums">{number(scan()!.failed)}</dd></div>
          </dl>
        </Show>
        <Show when={status()?.currentFile}><div class="min-w-0 text-sm">
          <p class="text-[var(--text-muted)]">Current file</p>
          <p id="settings-waveforms-current" class="break-all font-medium" title={status()!.currentFile}>{status()!.currentFile!.replaceAll('\\', '/').split('/').pop()}</p>
          <p class="break-all text-xs text-[var(--text-muted)]">{status()!.currentFile}</p>
        </div></Show>
        <p id="settings-waveforms-status" role="status" class="break-words text-sm text-[var(--text-muted)]">{pending() && status()?.phase === 'idle' ? 'Preparing…' : status()?.message}</p>
        <Show when={scan()?.lastError}><p class="break-words text-sm text-amber-200">Last file error: {scan()!.lastError}</p></Show>
      </Show>
    </Show>
    <p class="text-sm text-[var(--text-muted)]">Preparation continues when Settings is closed. Stop or quit to pause; Resume preparation continues after the last completed file, even after restarting SS. Changing or reindexing the library also stops preparation safely.</p>
    <p class="text-sm text-[var(--text-muted)]">Once a pass finishes, Update waveforms checks the library again, reuses valid overviews and prepares new or changed indexed files. Unreadable files are retried on that next pass. Zoom detail loads on demand. Playback and Pro Tools take priority over background preparation.</p>
    <Show when={error()}><p role="alert" class="break-words text-sm text-red-300">{error()}</p></Show>
    <p class="text-sm text-[var(--text-muted)]">Split sets count as one sound here. This pass includes failed attempts and retains its historical total; current physical-file and grouped-sound totals are shown in Settings → Update Library.</p>
  </section>
}
