import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { SoundRow, SortColumn, SortDir } from '../../../preload'
import { INTERNET_LIBRARY, WEB_SOURCES, type WebAudioAsset, type WebDownloadProgress, type WebSound, type WebSoundSource } from '../../../shared/webSounds'
import { Button } from './ui/Button'
import { SearchInput } from './ui/SearchInput'
import { ContextMenu, type MenuItem } from './ui/ContextMenu'
import { SoundTable } from './workstation/SoundTable'
import { compareSoundRows } from '../rowSorting'

const WEB_SOURCE_KEY = 'slipsound:web-source'

function savedWebSource(): WebSoundSource {
  try {
    const saved = localStorage.getItem(WEB_SOURCE_KEY)
    return WEB_SOURCES.find(provider => provider.id === saved)?.id ?? 'openverse'
  } catch { return 'openverse' }
}

export interface WebSoundSearchApi { onKeyDown: (event: KeyboardEvent) => void }
export default function WebSoundSearch(props: {
  active: boolean
  autoPlay: boolean
  spottedPaths: ReadonlySet<string>
  listenedPaths: ReadonlySet<string>
  onSelection: (asset: WebAudioAsset | null) => void
  onCountChange: (count: number) => void
  onNewSearch: () => void
  onAudition: (force?: boolean) => void
  onSpot: () => void
  onApi: (api: WebSoundSearchApi) => void
  onInteractionChange: (open: boolean) => void
}): JSX.Element {
  const [query, setQuery] = createSignal('')
  const [preferredSource, setPreferredSource] = createSignal<WebSoundSource>(savedWebSource())
  const [providers, setProviders] = createSignal<WebSoundSource[]>(WEB_SOURCES.filter(item => item.id !== 'freesound').map(item => item.id))
  const source = createMemo(() => providers().includes(preferredSource()) ? preferredSource() : 'openverse')
  const [searchAllSources, setSearchAllSources] = createSignal(false)
  const [sounds, setSounds] = createSignal<WebSound[]>([])
  const [pages, setPages] = createSignal<Partial<Record<WebSoundSource, number | null>>>({})
  const [pending, setPending] = createSignal<WebSoundSource[]>([])
  const [searched, setSearched] = createSignal(false)
  const [errors, setErrors] = createSignal<string[]>([])
  const [selectedId, setSelectedId] = createSignal<string>()
  const [asset, setAsset] = createSignal<WebAudioAsset | null>(null)
  const [assets, setAssets] = createSignal(new Map<string, WebAudioAsset>())
  const [download, setDownload] = createSignal<WebDownloadProgress>()
  const [sortBy, setSortBy] = createSignal<SortColumn>('filename')
  const [sortDir, setSortDir] = createSignal<SortDir>('asc')
  const [menu, setMenu] = createSignal<{ id: string; x: number; y: number }>()
  let searchVersion = 0, selectionVersion = 0, providerVersion = 0, downloadId: string | undefined
  let body: HTMLDivElement | undefined

  const selectedSound = createMemo(() => sounds().find(sound => sound.id === selectedId()))
  const duration = (value?: number | null): string => value === null || value === undefined ? '-' :
    `${Math.floor(value / 60).toString().padStart(2, '0')}:${Math.floor(value % 60).toString().padStart(2, '0')}`
  const asRow = (sound: WebSound, index: number): SoundRow => assets().get(sound.id)?.row ?? {
    id: index + 1, path: sound.page, filename: sound.filename || sound.title,
    popularity: 0, duration: sound.duration, channels: sound.channels ?? null, sample_rate: null, filesize: null,
    category: 'Uncategorized', subcategory: null, confidence: 0, matched_terms: [], category_manual: false,
    metadata: { description: sound.description || sound.title, library: sound.source, source: sound.creator }
  }
  const ordered = createMemo(() => sounds().map((sound, index) => ({ sound, row: asRow(sound, index) })).sort((a, b) => {
    return compareSoundRows(a.row, b.row, sortBy(), sortDir()) || a.sound.id.localeCompare(b.sound.id)
  }))
  const selectedIndex = (): number => ordered().findIndex(item => item.sound.id === selectedId())
  const nextSources = (): WebSoundSource[] => providers().filter(id => pages()[id])

  async function refreshProviders(): Promise<void> {
    const version = ++providerVersion
    try {
      const available = await window.api.getWebSources()
      if (version !== providerVersion) return
      const removed = providers().includes('freesound') && !available.includes('freesound')
      setProviders(available)
      if (removed) setErrors(previous => [...previous, 'Freesound is unavailable. Validate its API key in Settings → API Keys.'])
    } catch { if (version === providerVersion) setErrors(['Internet sources could not be refreshed.']) }
  }

  function cancelDownload(): void {
    selectionVersion++
    if (downloadId) void window.api.cancelWebPreparation(downloadId).catch(() => {})
    downloadId = undefined; setDownload(undefined)
  }
  function reset(): void {
    searchVersion++; cancelDownload()
    void window.api.cancelWebSearch().catch(() => {})
    setPending([]); setSounds([]); setPages({}); setSearched(false); setErrors([])
    setSelectedId(undefined); setAsset(null); setAssets(new Map()); setMenu(undefined)
    void window.api.releaseWebSelection().catch(() => {})
  }

  async function search(more = false): Promise<void> {
    if (!query().trim() || (!more && pending().length)) return
    if (!more) { reset(); props.onNewSearch() }
    const version = searchVersion, text = query().trim()
    const requested = more ? nextSources() : searchAllSources() ? providers() : [source()]
    setErrors([]); setSearched(true); setPending(requested)
    await Promise.allSettled(requested.map(async provider => {
      try {
        const result = await window.api.searchWebSounds(provider, text, true, more ? pages()[provider]! : 1)
        if (version !== searchVersion) return
        setSounds(previous => { const ids = new Set(previous.map(sound => sound.id)); return [...previous, ...result.sounds.filter(sound => !ids.has(sound.id))] })
        setPages(previous => ({ ...previous, [provider]: result.nextPage }))
        if (result.warnings?.length) setErrors(previous => [...previous, ...result.warnings!])
      } catch (error) {
        if (version === searchVersion) setErrors(previous => [...previous, `${WEB_SOURCES.find(item => item.id === provider)!.label}: ${error instanceof Error ? error.message : String(error)}`])
      } finally { if (version === searchVersion) setPending(previous => previous.filter(item => item !== provider)) }
    }))
  }

  async function choose(sound: WebSound, forcePlay = false): Promise<void> {
    if (selectedId() === sound.id && asset()?.sound.id === sound.id) {
      if (forcePlay || props.autoPlay) props.onAudition(forcePlay)
      return
    }
    cancelDownload(); setSelectedId(sound.id); setAsset(null); setErrors([])
    const version = ++selectionVersion, requestId = crypto.randomUUID(); downloadId = requestId
    setDownload({ requestId, completed: 0, message: 'Preparing Internet audio…' })
    try {
      const prepared = await window.api.prepareWebSound(sound.id, requestId)
      if (version !== selectionVersion || !props.active || selectedId() !== sound.id) return
      setAssets(previous => new Map(previous).set(sound.id, prepared)); setAsset(prepared)
      queueMicrotask(() => {
        if (version === selectionVersion && props.active && (forcePlay || props.autoPlay)) props.onAudition(forcePlay)
      })
    } catch (error) {
      if (version === selectionVersion && props.active) setErrors([error instanceof Error ? error.message : String(error)])
    } finally {
      if (version === selectionVersion) { setDownload(undefined); downloadId = undefined }
    }
  }

  function rowClick(index: number, force = false): void {
    const sound = ordered()[index]?.sound
    if (sound) void choose(sound, force)
  }
  function navigate(event: KeyboardEvent): void {
    if (!props.active || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !ordered().length) return
    event.preventDefault()
    const index = selectedIndex(), last = ordered().length - 1
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last :
      Math.max(0, Math.min(last, index + (event.key === 'ArrowDown' ? 1 : -1)))
    rowClick(next)
    if (body) body.scrollTop = Math.max(0, next * 20 - body.clientHeight / 2)
  }
  function credit(sound: WebSound): string {
    return `${sound.title}\n${sound.creator || 'Creator: see source page'}\n${sound.source}\n${sound.license}: ${sound.licenseUrl}\n${sound.page}${sound.rendition === 'preview' ? '\nDownloaded rendition: audio preview' : ''}`
  }
  function open(sound: WebSound): void { void window.api.openWebSound(sound.page).catch(error => setErrors([String(error)])) }
  function items(): MenuItem[] {
    const sound = sounds().find(item => item.id === menu()?.id)
    return sound ? [
      { id: 'web-result-source', label: 'Open source page', onClick: () => open(sound) },
      { id: 'web-result-credit', label: 'Copy attribution', onClick: () => window.api.writeClipboardText(credit(sound)) },
      { id: 'web-result-spot', label: 'Prepare & Spot', disabled: asset()?.sound.id !== sound.id, onClick: props.onSpot }
    ] : []
  }

  createEffect(() => props.onSelection(asset()))
  createEffect(() => props.onCountChange(sounds().length))
  createEffect(() => props.onInteractionChange(!!menu()))
  let wasActive = false, engaged = false
  createEffect(() => {
    const active = props.active
    if (active) engaged = true
    if (!active && wasActive) {
      searchVersion++; setPending([])
      cancelDownload(); setMenu(undefined)
      void window.api.cancelWebSearch().catch(() => {})
      void window.api.releaseWebSelection().catch(() => {})
    } else if (!wasActive && selectedId()) {
      const sound = selectedSound()
      if (sound) { setAsset(null); void choose(sound) }
    }
    wasActive = active
  })
  onMount(() => {
    void refreshProviders()
    onCleanup(window.api.onFreesoundChanged(change => { if (change.reset) reset(); void refreshProviders() }))
    props.onApi({ onKeyDown: navigate })
    onCleanup(window.api.onWebDownloadProgress(progress => {
      if (progress.requestId === downloadId) setDownload(progress)
    }))
    onCleanup(window.api.onPopularityChanged(update => {
      if (update.folder !== INTERNET_LIBRARY) return
      const next = new Map(assets())
      for (const [id, value] of next) if (value.row.path === update.path) next.set(id, { ...value, row: { ...value.row, popularity: update.popularity } })
      setAssets(next)
      const current = asset()
      if (current?.row.path === update.path) setAsset({ ...current, row: { ...current.row, popularity: update.popularity } })
    }))
  })
  onCleanup(() => { providerVersion++; if (engaged) reset(); props.onInteractionChange(false); props.onSelection(null) })

  return <section aria-label="Internet" class="flex flex-1 min-h-0 flex-col overflow-hidden">
    <form class="library-search flex items-center gap-2 border-b border-[var(--border-color)] px-4 py-3 shrink-0"
      onSubmit={event => { event.preventDefault(); void search() }}>
      <SearchInput id="web-sound-query" label="Search Internet sounds" prominent class="flex-1 min-w-0"
        value={query()} maxLength={200} onSubmit={() => void search()} onInput={value => { reset(); setQuery(value) }} placeholder="Search Internet sounds…"
        count={{ current: sounds().length, total: pending().length ? undefined : sounds().length }} />
      <select id="web-sound-source" aria-label="Web sound source" class="h-9 max-w-44 bg-[var(--bg-input)] border border-[var(--border-color)] rounded px-2"
        disabled={searchAllSources()} onChange={event => {
          const selected = event.currentTarget.value as WebSoundSource
          reset(); setPreferredSource(selected)
          try { localStorage.setItem(WEB_SOURCE_KEY, selected) }
          catch { /* Keep the source usable for this session if preferences cannot be saved. */ }
        }}>
        {/* Providers arrive asynchronously; apply selection when each option is created. */}
        {WEB_SOURCES.filter(provider => providers().includes(provider.id)).map(provider => <option value={provider.id} selected={source() === provider.id}>{provider.label}</option>)}
      </select>
      <label class="flex items-center gap-1 whitespace-nowrap text-sm"><input id="web-search-all-sources" type="checkbox" checked={searchAllSources()}
        onChange={event => { reset(); setSearchAllSources(event.currentTarget.checked) }} />Search All Sources</label>
      <Button id="web-search-submit" type="submit" variant="primary" disabled={!query().trim() || !!pending().length}>Search</Button>
      <Show when={pending().length}><Button type="button" onClick={() => { searchVersion++; void window.api.cancelWebSearch(); setPending([]) }}>Stop</Button></Show>
    </form>
    <div class="flex items-center gap-2 px-4 min-h-7 shrink-0 text-sm text-[var(--text-muted)] border-b border-[var(--border-color)]">
      <Show when={selectedSound()} fallback={<span class="truncate">CC0 / public domain / CC BY · NASA usage terms · Freesound: configure API Keys in Settings</span>}>
        {sound => <><span class="truncate" title={credit(sound())}>{sound().source} · {sound().license} · {asset()?.sound.format || sound().format || 'Audio'}{sound().rendition === 'preview' ? ' preview' : ''} · {sound().creator || 'See source'}</span>
          <button type="button" class="underline shrink-0" onClick={() => open(sound())}>Open source</button>
          <button type="button" class="underline shrink-0" onClick={() => window.api.writeClipboardText(credit(sound()))}>Copy credit</button></>}
      </Show>
      <Show when={download()}>{value => <span class="ml-auto truncate" role="status">{value().message} {Math.floor(value().completed / 1048576)}{value().total ? `/${Math.ceil(value().total! / 1048576)}` : ''} MB
        <button type="button" class="underline ml-2" onClick={cancelDownload}>Cancel</button></span>}</Show>
      <Show when={pending().length}><span class="ml-auto shrink-0" role="status">Searching {pending().length} source{pending().length === 1 ? '' : 's'}…</span></Show>
    </div>
    <Show when={errors().length}><p role="alert" class="px-4 py-1 text-sm text-red-300 shrink-0 max-h-16 overflow-auto">{errors().join(' · ')}</p></Show>
    <SoundTable idPrefix="web" results={ordered().map(item => item.row)} resultOffset={0} spottedPaths={props.spottedPaths}
      listenedPaths={props.listenedPaths}
      sourceOnline selected={selectedIndex()} multiSelected={new Map()}
      sortBy={sortBy()} sortDir={sortDir()} loadingMore={!!pending().length} matchingCount={sounds().length}
      hasMore={!!nextSources().length} countPending={!!pending().length} listContainerRef={element => { body = element }}
      onToggleSort={column => { if (sortBy() === column) setSortDir(value => value === 'asc' ? 'desc' : 'asc'); else { setSortBy(column); setSortDir(column === 'popularity' ? 'desc' : 'asc') } }}
      onRowClick={index => rowClick(index)} onRowDblClick={index => rowClick(index, true)}
      onRowContextMenu={(index, event) => { event.preventDefault(); const sound = ordered()[index]?.sound; if (sound) { rowClick(index); setMenu({ id: sound.id, x: event.clientX, y: event.clientY }) } }}
      emptyMessage={!searched() ? 'Search Internet sounds; Freesound becomes available after API key validation' : pending().length ? 'Searching public sources…' : 'No audio with the selected licenses on these pages'}
      formatDuration={duration} />
    <Show when={nextSources().length}><div class="px-4 py-1 shrink-0"><Button id="web-more-results" size="xs" disabled={!!pending().length} onClick={() => void search(true)}>More results</Button></div></Show>
    <ContextMenu id="web-result-menu" isOpen={!!menu()} x={menu()?.x ?? 0} y={menu()?.y ?? 0} items={items()} onClose={() => setMenu(undefined)} />
  </section>
}
