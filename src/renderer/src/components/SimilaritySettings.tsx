import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { SimilaritySettings as EngineSettings, SimilarityStatus, SimilarityScanProgress } from '../../../shared/similarity'
import { Button } from './ui/Button'
import { Fingerprint, LoaderCircle } from 'lucide-solid'
import { ClapTextSearchIcon } from './AudioControlIcons'

export default function SimilaritySettings(): JSX.Element {
  const [settings, setSettings] = createSignal<EngineSettings>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal('')
  const [refreshing, setRefreshing] = createSignal(true), [elapsed, setElapsed] = createSignal(0)
  const [loadingMessage, setLoadingMessage] = createSignal('Opening Similarity Engine settings…')
  let loadingSince = performance.now()
  let alive = true, latest: SimilarityStatus | undefined, eventVersion = 0, requestVersion = 0
  const status = (): SimilarityStatus | null => settings()?.status ?? null
  const working = (): boolean => pending() || (!!status() && status()!.phase !== 'idle')
  const running = (): boolean => refreshing() || working()
  const checkpoint = (): SimilarityScanProgress | undefined => status()?.scan
  const progress = (): { done: number; total: number } => status()?.phase === 'download'
    ? { done: status()!.done, total: status()!.total }
    : checkpoint() ?? { done: 0, total: 0 }
  function updateStatus(value: SimilarityStatus): void {
    eventVersion++
    latest = value
    setSettings(current => current ? { ...current, status: value } : current)
  }
  async function refreshSettings(): Promise<void> {
    const request = ++requestVersion, version = eventVersion
    loadingSince = performance.now(); setElapsed(0); setRefreshing(true); setError('')
    setLoadingMessage('Opening Similarity Engine settings…')
    try {
      const value = await window.api.getSimilaritySettings()
      if (alive && request === requestVersion) {
        setError('')
        setSettings({ ...value, status: eventVersion === version ? value.status : latest ?? value.status })
      }
    } catch (cause) { if (alive && request === requestVersion) setError(String(cause)) }
    finally { if (alive && request === requestVersion) setRefreshing(false) }
  }
  onMount(() => {
    const timer = setInterval(() => { if (refreshing()) setElapsed(Math.floor((performance.now() - loadingSince) / 1000)) }, 250)
    onCleanup(() => clearInterval(timer))
    onCleanup(window.api.onSimilaritySettingsProgress(message => { if (alive && refreshing()) setLoadingMessage(message) }))
    onCleanup(window.api.onSimilarityProgress(value => { if (alive) updateStatus(value) }))
    onCleanup(window.api.onReindexEnd(() => { void refreshSettings() }))
    void refreshSettings()
  })
  // Scanning is owned by the main process; closing Settings only removes this view's listener.
  onCleanup(() => { alive = false })
  async function run(work: () => Promise<SimilarityStatus>): Promise<void> {
    if (running() || !settings()?.library) return
    setPending(true); setError('')
    try { const value = await work(); if (alive) updateStatus(value) }
    catch (cause) { if (alive) setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (alive) setPending(false) }
  }
  function LoadingFeedback(): JSX.Element {
    return <div id="settings-similarity-loading" role="status" aria-live="polite"
      class="flex flex-col gap-2 rounded-[3px] border border-[var(--border-color)] p-3 text-sm">
      <div class="flex items-center gap-2"><LoaderCircle size={17} class="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <span class="font-semibold">{settings() ? 'Refreshing settings…' : 'Loading settings…'}</span>
        <span id="settings-similarity-loading-time" aria-hidden="true" class="ml-auto tabular-nums text-[var(--text-muted)]">{elapsed()} s</span>
      </div>
      <p id="settings-similarity-loading-stage" class="break-words text-[var(--text-muted)]">{loadingMessage()}</p>
      <p class="text-xs text-[var(--text-muted)]">Large indexes can take longer to open and count. You can close Settings while this finishes. Reading settings does not start an audio scan.</p>
    </div>
  }
  return <section id="settings-section-similarity" aria-labelledby="settings-similarity-title" class="flex min-w-0 flex-col gap-4">
    <h3 id="settings-similarity-title" class="font-semibold">Similarity Engine</h3>
    <p id="settings-similarity-intro" class="text-sm text-[var(--text-muted)]">Find sounds with similar timbre, texture or sound events using CLAP audio analysis. Description, Category, Library and Source do not affect the similarity score.</p>
    <ol id="settings-similarity-workflow" class="list-decimal space-y-2 pl-5 text-sm text-[var(--text-muted)]">
      <li><strong class="text-[var(--text-main)]">Download the model once.</strong> Download the 34 MB model if it is not already installed. It is already trained; scanning your library does not train it again.</li>
      <li><strong class="text-[var(--text-main)]">Scan your library.</strong> For sounds longer than 10 seconds, SS analyzes three 10-second excerpts: beginning, middle and end. Shorter sounds are analyzed in full. CLAP turns these excerpts into one saved audio signature per sound.</li>
      <li><strong class="text-[var(--text-main)]">Find Similar in Local.</strong> Select an analyzed sound and click <span class="inline-flex items-center gap-1 text-[var(--text-main)]"><Fingerprint size={13} aria-hidden="true" />Find Similar</span>, beside the CLAP text-search bubble, or choose Find Similar… from a sound's right-click menu. The original sound stays first, followed by results ranked by similarity. Column sorting keeps the original first. Turn Find Similar off to return to your previous search.</li>
      <li><strong class="text-[var(--text-main)]">Optional: search audio from text.</strong> Download the additional 129 MB text model below. In Local, the <span class="inline-flex items-center align-middle text-[var(--text-main)]"><ClapTextSearchIcon /></span> bubble between Find Similar and Shuffle enables CLAP Text Search. Describe a sound in English and press Enter. It searches saved audio signatures independently of metadata, reusing your existing analysis. No library rescan is required. Pause an active scan before downloading, then Resume scan afterward.</li>
    </ol>
    <Show when={settings()} fallback={<Show when={refreshing()} fallback={<p>Settings could not be loaded.</p>}><LoadingFeedback /></Show>}>
      <Show when={refreshing()}><LoadingFeedback /></Show>
      <Show when={settings()!.library} fallback={<p>Open a Local library to prepare and scan it.</p>}>
        <p class="break-words text-sm"><strong>Active library:</strong> {settings()!.library}</p>
        <Show when={status()}>
          <div class="flex flex-wrap gap-2">
            <Show when={!status()!.modelReady}><Button id="settings-similarity-download" disabled={running()}
              onClick={() => void run(() => window.api.prepareSimilarity())}>Download local model · 34 MB</Button></Show>
            <Show when={!status()!.textModelReady}><Button id="settings-similarity-download-text" disabled={running()}
              onClick={() => void run(() => window.api.prepareTextSimilarity())}>Download text model · 129 MB</Button></Show>
            <Show when={status()!.textModelReady}><span id="settings-similarity-text-ready" class="self-center text-sm text-[var(--text-muted)]">CLAP text model ready</span></Show>
            <Button id="settings-similarity-scan" variant="primary" disabled={running() || !status()!.modelReady}
              onClick={() => void run(() => window.api.scanSimilarity())}>
              {checkpoint() && !checkpoint()!.complete ? 'Resume scan' : 'Scan entire library'}
            </Button>
            <Show when={working()}><Button id="settings-similarity-pause" disabled={status()!.phase === 'stopping'}
              onClick={() => void window.api.stopSimilarity().catch(cause => setError(String(cause)))}>
              {status()!.phase === 'download' ? 'Cancel download' : 'Pause scan'}
            </Button></Show>
          </div>
          <Show when={status()!.libraryTotal !== undefined}>
            <p id="settings-similarity-library-total" class="text-sm">Local library: {status()!.libraryTotal!.toLocaleString()} available sounds</p>
          </Show>
          <p id="settings-similarity-saved" class="text-sm">{status()!.indexed.toLocaleString()} signatures saved</p>
          <Show when={checkpoint() || status()!.phase === 'download'}>
            <progress id="settings-similarity-progress" class="block h-2 w-full accent-[var(--accent-color)]" value={progress().done} max={Math.max(1, progress().total)} />
            <p class="text-sm text-[var(--text-muted)]">{status()!.phase === 'download'
              ? `${Math.round(progress().done / 1000000)} / ${Math.ceil(progress().total / 1000000)} MB`
              : `${progress().done.toLocaleString()} / ${progress().total.toLocaleString()} sounds checked this pass · ${checkpoint()?.reused.toLocaleString() ?? 0} reused · ${checkpoint()?.failed.toLocaleString() ?? 0} failed`}</p>
          </Show>
          <p id="settings-similarity-status" role="status" class="break-words text-sm text-[var(--text-muted)]">{pending() && status()!.phase === 'idle' ? 'Preparing scan…' : status()!.message}</p>
          <Show when={checkpoint()?.lastError}><p class="break-words text-sm text-amber-200">Last file error: {checkpoint()!.lastError}</p></Show>
        </Show>
      </Show>
      <p class="text-sm text-[var(--text-muted)]"><strong class="text-[var(--text-main)]">Pause and resume:</strong> Scanning continues with Settings closed. Pause or quit SS to stop. Resume scan continues after the last completed file, including after a restart. Playback and Pro Tools temporarily pause analysis, then it resumes automatically.</p>
      <p class="text-sm text-[var(--text-muted)]"><strong class="text-[var(--text-main)]">Keep analysis current:</strong> After a pass finishes, Scan entire library checks newly indexed or changed audio and reuses valid signatures. Find Similar is available automatically when the selected sound has a current saved signature; unprocessed sounds are excluded.</p>
      <p class="text-sm text-[var(--text-muted)]">After Update Library, the library total refreshes independently of saved signatures. New available files are included when the current scan continues or resumes, preserving its saved position. Waveform preparation does not create similarity signatures.</p>
      <p class="text-sm text-[var(--text-muted)]">Split sets count as one sound. Pass counters include failed attempts and can retain a different total after removals; the available-sound count above reflects the current catalog. Settings → Update Library shows both physical files and grouped sounds.</p>
      <p id="settings-similarity-startup" class="text-sm text-[var(--text-muted)]"><strong class="text-[var(--text-main)]">Faster reopening:</strong> The first search after signature changes prepares and saves a search index. This preparation can take longer once. Later launches load the prepared index directly, without decoding and normalizing every saved signature again. Searches within the same opening reuse RAM. Loading still takes some disk time; progress distinguishes preparing, saving and loading.</p>
      <Show when={settings()!.error || error()}><p role="alert" class="break-words text-sm text-red-300">{error() || settings()!.error}</p><Button disabled={refreshing()} onClick={() => void refreshSettings()}>Retry loading settings</Button></Show>
    </Show>
    <details id="settings-similarity-details" class="rounded border border-[var(--border-color)] p-3 text-sm text-[var(--text-muted)]">
      <summary class="cursor-pointer font-semibold text-[var(--text-main)]">Audio analysis, storage and privacy</summary>
      <div class="mt-2 flex flex-col gap-2">
        <p>Each excerpt is converted into a time/frequency representation. The model produces 512 values; SS combines the excerpt results into one signature. For multichannel audio, it analyzes the strongest channel in each excerpt. Short events outside the sampled excerpts may be missed, and acoustically similar sounds can have different real-world sources.</p>
        <p>Signatures use about 2 KB per sound before database overhead: roughly 1.2 GB for 600,000 sounds. The model uses 34 MB. The prepared search index adds roughly 1.5 GB of local disk space for 700,000 signatures and can be rebuilt automatically if missing or damaged. Closing or switching libraries, or quitting SS, releases search memory while retaining the model, saved signatures, prepared index and scan position.</p>
        <p>After the model downloads, analysis and searches run locally. Audio and text queries are never uploaded. CLAP text search uses the matching 129 MB encoder/tokenizer and the same saved audio signatures. Results load progressively beyond the first 100; scrolling and sorting reuse the scores from that search. English descriptions work best; semantic relevance does not guarantee every detail or Boolean exclusions. Source audio is unchanged. Existing waveform and Spectral caches are separate from similarity signatures.</p>
      </div>
    </details>
    <Show when={!settings() && error()}><p role="alert" class="break-words text-sm text-red-300">{error()}</p><Button disabled={refreshing()} onClick={() => void refreshSettings()}>Retry loading settings</Button></Show>
  </section>
}
