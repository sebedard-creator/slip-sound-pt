import { createSignal, onMount, onCleanup, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { LibraryUpdateSettings as UpdateSettings, LibraryUpdateStatus, LibraryUpdateProgress } from '../../../shared/libraryUpdate'
import type { CatalogCounts } from '../../../shared/catalog'
import { LoaderCircle } from 'lucide-solid'
import { Button } from './ui/Button'
import { ProgressBar } from './ui/ProgressBar'

export default function LibraryUpdateSettings(): JSX.Element {
  const [settings, setSettings] = createSignal<UpdateSettings>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal('')
  const [counts, setCounts] = createSignal<CatalogCounts>(), [counting, setCounting] = createSignal(false), [countsError, setCountsError] = createSignal('')
  let countsVersion = 0
  let alive = true, latest: LibraryUpdateStatus | undefined
  const status = (): LibraryUpdateStatus | null => settings()?.status ?? null
  const progress = (): LibraryUpdateProgress | undefined => status()?.progress
  const running = (): boolean => pending() || (!!status() && status()!.phase !== 'idle')
  const discovering = (): boolean => !progress() || progress()!.stage === 'discover'
  const number = (value: number | undefined): string => (value ?? 0).toLocaleString()
  async function refreshCounts(): Promise<void> {
    const library = settings()?.library
    if (!library) return
    const version = ++countsVersion; setCounting(true); setCountsError('')
    try {
      const result = await window.api.getLibraryCounts()
      if (alive && version === countsVersion && result && result.folder === library && settings()?.library === library) setCounts(result.counts)
    } catch (cause) { if (alive && version === countsVersion) setCountsError(String(cause)) }
    finally { if (alive && version === countsVersion) setCounting(false) }
  }
  function update(value: LibraryUpdateStatus): void {
    latest = value
    setSettings(current => current?.library === value.library ? { ...current, status: value } : current)
  }
  onMount(() => {
    onCleanup(window.api.onLibraryUpdateProgress(update))
    onCleanup(window.api.onReindexEnd(() => { void refreshCounts() }))
    refreshSettings()
  })
  function refreshSettings(): void {
    setError('')
    void window.api.getLibraryUpdateSettings().then(value => {
      if (alive) { setSettings({ ...value, status: latest?.library === value.library ? latest : value.status }); void refreshCounts() }
    }).catch(cause => { if (alive) setError(String(cause)) })
  }
  onCleanup(() => { alive = false })
  async function start(): Promise<void> {
    if (running()) return
    setPending(true); setError('')
    try { await window.api.reindex() }
    catch (cause) { if (alive) setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (alive) setPending(false) }
  }

  return <section id="settings-section-library-update" aria-labelledby="settings-library-update-title" class="flex min-w-0 flex-col gap-4">
    <h3 id="settings-library-update-title" class="font-semibold">Update Library</h3>
    <p class="text-sm text-[var(--text-muted)]">Find new audio and refresh changed metadata in the active Local library. Existing IDs, Popularity and manual category edits are retained.</p>
    <Show when={settings()} fallback={<p role="status">Loading library update settings…</p>}>
      <Show when={settings()!.library} fallback={<p>Open a Local library to update its index.</p>}>
        <p class="break-words text-sm"><strong>Active library:</strong> {settings()!.library}</p>
        <section id="settings-library-totals" aria-label="Current catalog totals" class="flex flex-col gap-2 text-sm">
          <p class="font-semibold">Current catalog totals</p>
          <Show when={counts()}>{value => <>
            <dl class="grid grid-cols-2 gap-3">
              <div><dt class="text-[var(--text-muted)]">Physical files indexed</dt><dd id="settings-library-physical-total" class="font-semibold tabular-nums">{number(value().physicalFiles)}</dd></div>
              <div><dt class="text-[var(--text-muted)]">Sounds indexed · split sets grouped</dt><dd id="settings-library-sound-total" class="font-semibold tabular-nums">{number(value().sounds)}</dd></div>
            </dl>
            <Show when={value().availablePhysicalFiles !== value().physicalFiles || value().availableSounds !== value().sounds}>
              <p class="text-xs text-[var(--text-muted)]">{number(value().availableSounds)} available sounds · {number(value().sounds - value().availableSounds)} sounds / {number(value().physicalFiles - value().availablePhysicalFiles)} physical files marked unavailable</p>
            </Show>
          </>}</Show>
          <Show when={counting()}><p role="status" class="flex items-center gap-2 text-xs text-[var(--text-muted)]"><LoaderCircle size={14} class="animate-spin motion-reduce:animate-none" aria-hidden="true" />{counts() ? 'Refreshing catalog totals…' : 'Reading catalog totals…'}</p></Show>
          <Show when={countsError()}><p role="alert" class="break-words text-xs text-red-300">{countsError()}</p><Button disabled={counting()} onClick={() => void refreshCounts()}>Retry totals</Button></Show>
          <p class="text-xs text-[var(--text-muted)]">A stereo split set is 2 files / 1 sound; a 5.1 split set is 6 files / 1 sound. Waveforms and Similarity process available sounds.</p>
        </section>
        <div class="flex flex-wrap gap-2">
          <Button id="settings-library-update-start" variant="primary" disabled={running() || !settings()!.online} onClick={() => void start()}>
            {progress() && progress()!.stage !== 'complete' ? 'Resume update' : 'Update Library'}
          </Button>
          <Show when={running()}><Button id="settings-library-update-stop" disabled={status()?.phase === 'stopping'}
            onClick={() => { void window.api.stopLibraryUpdate().catch(cause => { if (alive) setError(String(cause)) }) }}>
            {status()?.phase === 'stopping' ? 'Stopping…' : 'Stop update'}
          </Button></Show>
        </div>
        <Show when={!settings()!.online}>
          <p class="text-sm text-amber-200">{settings()!.offlineReason} If the library moved or its identity changed, open Browse Local Libraries and click Reconnect next to the library.</p>
          <Button onClick={refreshSettings}>Retry connection</Button>
        </Show>
        <Show when={progress()}>
          <div role="progressbar" aria-label="Library update" aria-valuemin={0}
            aria-valuemax={discovering() ? undefined : Math.max(1, progress()!.total)} aria-valuenow={discovering() ? undefined : progress()!.done}>
            <ProgressBar label={discovering() ? 'Discovering physical files' : status()?.phase === 'finalizing' ? 'Finalizing index' : 'Physical files checked · this pass'}
              value={discovering() ? running() ? undefined : 0 : progress()!.total ? 100 * progress()!.done / progress()!.total : 100}
              statusText={discovering() ? `${number(progress()!.total)} found · total pending`
                : `${number(progress()!.done)} / ${number(progress()!.total)} · ${progress()!.total ? Math.floor(100 * progress()!.done / progress()!.total) : 100}%`} />
          </div>
          <p class="text-sm text-[var(--text-muted)]">{number(progress()!.foldersDone)} folders checked · {number(progress()!.foldersRemaining)} folders pending</p>
          <dl id="settings-library-update-counts" class="grid grid-cols-3 gap-3 rounded border border-[var(--border-color)] p-3 text-sm">
            <div><dt class="text-[var(--text-muted)]">Added</dt><dd class="font-semibold tabular-nums">{number(progress()!.added)}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Updated</dt><dd class="font-semibold tabular-nums">{number(progress()!.updated)}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Unchanged</dt><dd class="font-semibold tabular-nums">{number(progress()!.unchanged)}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Remaining files</dt><dd class="font-semibold tabular-nums">{discovering() ? '—' : number(progress()!.total - progress()!.done)}</dd></div>
            <div><dt class="text-[var(--text-muted)]">Errors</dt><dd class="font-semibold tabular-nums">{number(progress()!.failed + progress()!.errors)}</dd></div>
          </dl>
        </Show>
        <Show when={status()?.currentPath}><div class="min-w-0 text-sm">
          <p class="text-[var(--text-muted)]">{discovering() ? 'Current folder' : 'Current file'}</p>
          <p id="settings-library-update-current" class="break-all font-medium">{status()!.currentPath!.replaceAll('\\', '/').split('/').pop()}</p>
          <p class="break-all text-xs text-[var(--text-muted)]">{status()!.currentPath}</p>
        </div></Show>
        <p id="settings-library-update-status" role="status" class="break-words text-sm text-[var(--text-muted)]">{pending() && status()?.phase === 'idle' ? 'Preparing update…' : status()?.message}</p>
        <Show when={progress()?.lastError}><p class="break-words text-sm text-amber-200">Last error: {progress()!.lastError}</p></Show>
      </Show>
    </Show>
    <p class="text-sm text-[var(--text-muted)]">Updates continue with Settings closed. Stop or quit to pause; Resume update uses saved folder and file queues after a restart. The unfinished directory or uncommitted batch may be checked again. A completed pass offers a new update for later additions and changes.</p>
    <p class="text-sm text-[var(--text-muted)]">The total becomes exact after file discovery. Counts include physical split-channel files. Only a complete, error-free update can mark absent media unavailable; stopping retains existing records. Audio files are never modified. Stop the update before editing metadata or sending sounds to Pro Tools.</p>
    <Show when={error()}><p role="alert" class="break-words text-sm text-red-300">{error()}</p></Show>
    <p class="text-sm text-[var(--text-muted)]">Current catalog totals refresh after an update or duplicate cleanup. Progress describes the current or last pass, including failed attempts; it can differ from today's catalog after additions or removals.</p>
  </section>
}
