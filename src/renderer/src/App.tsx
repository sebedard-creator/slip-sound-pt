import WebSoundSearch, { type WebSoundSearchApi } from './components/WebSoundSearch'
import type { JSX, Accessor } from 'solid-js'
import { batch, createSignal, createEffect, createMemo, Show, onCleanup, onMount, untrack } from 'solid-js'
import type {
  SoundRow,
  CatalogView,
  RecentEntry,
  SearchParams,
  SortColumn,
  SortDir
} from '../../preload/index'
import WaveformPreview, { WaveformApi } from './components/WaveformPreview'
import HelpModal from './components/HelpModal'
import { isVerb, type Verb } from '../../shared/verb'
import SettingsModal from './components/SettingsModal'
import MetadataEditor from './components/MetadataEditor'
import BatchMetadataEditor from './components/BatchMetadataEditor'
import type { BatchMetadataSelection } from '../../shared/batchMetadata'
import { proToolsChannelsCompatible, type ProToolsTarget, type QuickSpotRequest, type QuickSpotSequenceRequest, type TransferRegion } from '../../shared/proTools'
import { fetchAllMatchingSounds } from './selection'
import { ThemeProvider } from './themes/context'
import { WorkstationMenuBar } from './components/workstation/WorkstationMenuBar'
import { SearchMacros } from './components/workstation/SearchMacros'
import type { SearchMacro } from './searchMacros'
import {
  SoundTable,
  SOUND_TABLE_COLUMNS,
  SOUND_ROW_HEIGHT
} from './components/workstation/SoundTable'
import { WorkstationStatusBar } from './components/workstation/WorkstationStatusBar'
import { LocalLibraries } from './components/workstation/LocalLibraries'
import { ToastContainer, showToast } from './components/ui/Toast'
import { SearchInput } from './components/ui/SearchInput'
import { IconButton } from './components/ui/IconButton'
import { Tooltip } from './components/ui/Tooltip'
import { ClapTextSearchIcon } from './components/AudioControlIcons'
import { clapTextQuery, MAX_CLAP_TEXT_LENGTH } from '../../shared/clapText'
import { ContextMenu, type MenuItem } from './components/ui/ContextMenu'
import { Copy, FolderOpen, Pencil, Play, Fingerprint, Shuffle } from 'lucide-solid'
import type { SimilarityMatch, SimilarityReferenceStatus, SimilarityPageInfo, SimilarityResultPage } from '../../shared/similarity'
import { compareSoundRows } from './rowSorting'
import {
  connectProToolsProgress,
  isProToolsCancelled,
  runProToolsOperation,
  proToolsProgress
} from './proToolsProgress'
import { ProToolsProgressModal } from './components/ProToolsProgressModal'
import { canSearchLibrary, librarySearchError } from './librarySearch'
import { fetchLibraryBoundary, LIBRARY_PAGE_SIZE } from './libraryPages'
import { validateClipGainDb } from '../../shared/clipGain'
import type { WebAudioAsset } from '../../shared/webSounds'
import { readSearchHistory, withRecentSearch, writeSearchHistory, type SearchHistoryEntry } from './searchHistory'
import type { SourceSyncPoint } from '../../shared/syncPoint'
import { formatRegionTime } from '../../shared/regionTime'

function similarityRegionLabel(region: TransferRegion): string {
  return `${formatRegionTime(region.start)} – ${formatRegionTime(region.end)}`
}

function formatDuration(d?: number | null): string {
  if (d === null || d === undefined || !Number.isFinite(d) || d < 0) return '-'
  const seconds = Math.floor(d)
  const minutes = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0')
  return `${minutes}:${(seconds % 60).toString().padStart(2, '0')}`
}

function isTextEntry(element: Element | null): boolean {
  return (
    element?.tagName === 'TEXTAREA' ||
    element?.tagName === 'SELECT' ||
    (element instanceof HTMLElement && element.isContentEditable) ||
    (element?.tagName === 'INPUT' &&
      !['range', 'checkbox', 'radio', 'button'].includes((element as HTMLInputElement).type))
  )
}

function createPlaybackToggle(key: 'autoplay' | 'spectral' | 'loop-playback' | 'ear-protection'): [Accessor<boolean>, () => void] {
  const storageKey = `slipsound:${key}`
  let initial = key !== 'ear-protection'
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved !== null) initial = key === 'ear-protection' ? saved === 'true' : saved !== 'false'
  } catch { /* Use the first-launch default. */ }
  const [enabled, setEnabled] = createSignal(initial)
  return [enabled, () => {
    const next = !enabled()
    setEnabled(next)
    try { localStorage.setItem(storageKey, String(next)) }
    catch { showToast({ type: 'warning', title: 'Playback setting not saved', message: 'The change applies now, but could not be saved for the next launch.' }) }
  }]
}

function MainWorkstation(): JSX.Element {
  const [folder, setFolder] = createSignal<CatalogView | null>(null)
  const [recent, setRecent] = createSignal<RecentEntry[]>([])
  const [query, setQuery] = createSignal('')
  const [searchHistory, setSearchHistory] = createSignal(readSearchHistory())
  let historyStorageWarning = false
  const searchError = createMemo(() => librarySearchError(query()))
  const [submittedQuery, setSubmittedQuery] = createSignal<string | null>(null)
  const searchReady = (): boolean =>
    canSearchLibrary(query()) || (submittedQuery() === query() && canSearchLibrary(query(), true))
  const [channels, setChannels] = createSignal<string>('')
  const [openingCatalog, setOpeningCatalog] = createSignal(false)
  const [results, setResults] = createSignal<SoundRow[]>([])
  const [resultOffset, setResultOffset] = createSignal(0)
  const [spottedPaths, setSpottedPaths] = createSignal<ReadonlySet<string>>(new Set())
  const [listenedPaths, setListenedPaths] = createSignal<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = createSignal(0)
  const [rowMenu, setRowMenu] = createSignal<{
    x: number
    y: number
    index: number
    targets: SoundRow[]
  } | null>(null)
  const [selectionProgress, setSelectionProgress] = createSignal<{ done: number; total: number }>()
  const [multiSelected, setMultiSelected] = createSignal<Map<string, SoundRow>>(new Map())
  const [reindexing, setReindexing] = createSignal(false)
  const [showHelp, setShowHelp] = createSignal(false)
  const [showSettings, setShowSettings] = createSignal(false)
  const [settingsSection, setSettingsSection] = createSignal<'library'>()
  const [macroInteraction, setMacroInteraction] = createSignal(false)
  const [historyInteraction, setHistoryInteraction] = createSignal(false)
  const [webInteraction, setWebInteraction] = createSignal(false)
  const searchInteraction = (): boolean => macroInteraction() || historyInteraction() || webInteraction()
  const [macroClipGainDb, setMacroClipGainDb] = createSignal(0)
  let macroRunVersion = 0
  function handleMacroInteraction(open: boolean): void {
    macroRunVersion++
    setMacroInteraction(open)
  }
  function handleHistoryInteraction(open: boolean): void {
    macroRunVersion++
    setHistoryInteraction(open)
  }
  onCleanup(() => { macroRunVersion++ })
  const [metadataEditor, setMetadataEditor] = createSignal<SoundRow | null>(null)
  const [batchMetadataEditor, setBatchMetadataEditor] = createSignal<BatchMetadataSelection | null>(null)
  const [autoPlay, toggleAutoPlay] = createPlaybackToggle('autoplay')
  const [spectral, toggleSpectral] = createPlaybackToggle('spectral')
  const [loopPlayback, toggleLoopPlayback] = createPlaybackToggle('loop-playback')
  const [earProtection, toggleEarProtection] = createPlaybackToggle('ear-protection')
  const [matchingCount, setMatchingCount] = createSignal(0)
  const [countPending, setCountPending] = createSignal(false)
  const [hasMore, setHasMore] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [showLibraries, setShowLibraries] = createSignal(false)
  const [webSearch, setWebSearch] = createSignal(false)
  const [webAsset, setWebAsset] = createSignal<WebAudioAsset | null>(null)
  const [webCount, setWebCount] = createSignal(0)
  const directSpotSupported = window.electron?.process.platform === 'darwin'
  const [directSpotBusy, setDirectSpotBusy] = createSignal(false)
  const [syncPointSaving, setSyncPointSaving] = createSignal(false)
  const [directSpotError, setDirectSpotError] = createSignal('')
  const [proToolsSessionPath, setProToolsSessionPath] = createSignal<string | null>(null)
  let sessionReadVersion = 0
  let uncertainSpot: { sourcePath: string; token: string } | undefined
  onMount(() => {
    let disposed = false
    async function refreshSession(): Promise<void> {
      const version = ++sessionReadVersion
      const path = await window.api.proToolsSessionPath().catch(() => null)
      if (!disposed && version === sessionReadVersion) setProToolsSessionPath(path)
    }
    void refreshSession()
    window.addEventListener('focus', refreshSession)
    onCleanup(() => {
      disposed = true
      window.removeEventListener('focus', refreshSession)
    })
  })
  const [verbEnabled, setVerbEnabled] = createSignal(false)
  const [verbPreset, setVerbPreset] = createSignal<Verb>((() => {
    try {
      const value = localStorage.getItem('slipsound:verb')
      if (isVerb(value)) return value
    } catch { /* Storage is optional. */ }
    return 'small'
  })())
  const verb = (): Verb | undefined => verbEnabled() ? verbPreset() : undefined
  function selectVerb(preset: Verb): void {
    setVerbPreset(preset)
    try { localStorage.setItem('slipsound:verb', preset) } catch { /* Keep the session choice. */ }
  }
  const [phat, setPhat] = createSignal(false)
  const [sumToMono, setSumToMono] = createSignal(false)
  const [exportAsRegion, setExportAsRegion] = createSignal(true)
  const [varispeed, setVarispeed] = createSignal(1)
  const [preservePitch, setPreservePitch] = createSignal(localStorage.getItem('slipsound:preserve-pitch') === 'true')
  createEffect(() => localStorage.setItem('slipsound:preserve-pitch', String(preservePitch())))
  const storedSortColumn = localStorage.getItem('slipsound:sortby')
  const [sortBy, setSortBy] = createSignal<SortColumn>(
    SOUND_TABLE_COLUMNS.find((column) => column.id === storedSortColumn)?.id ?? 'filename'
  )
  const [sortDir, setSortDir] = createSignal<SortDir>(
    (localStorage.getItem('slipsound:sortdir') as SortDir) || 'asc'
  )
  const [shuffleSeed, setShuffleSeed] = createSignal<number>()
  type NormalView = { rows: SoundRow[]; offset: number; selected: number; multiple: Map<string, SoundRow>;
    total: number; more: boolean; counting: boolean; scroll: number; rate: number; gain: number; dirty: boolean }
  type SimilarView = { request: number; normal: NormalView; matches: SimilarityMatch[];
    pending: boolean; indexed?: number; sortBy?: SortColumn; sortDir: SortDir } &
    ({ kind: 'audio'; seed: SoundRow; region?: TransferRegion } | { kind: 'text'; text: string; executed: boolean;
      page?: SimilarityPageInfo; ranks?: Map<number, number>; orderDirty?: boolean })
  const [similarity, setSimilarity] = createSignal<SimilarView>()
  const audioSimilarity = createMemo(() => similarity()?.kind === 'audio')
  const textSimilarity = createMemo(() => similarity()?.kind === 'text')
  const localSearchText = (): string => { const mode = similarity(); return mode?.kind === 'text' ? mode.text : query() }
  const [similarityMessage, setSimilarityMessage] = createSignal('')
  const [similarityReference, setSimilarityReference] = createSignal<SimilarityReferenceStatus>({ available: false, message: 'Select an available clip to find similar sounds.' })
  let referenceCheck = 0, referenceTimer: ReturnType<typeof setTimeout> | undefined
  let similarityRequest = 0

  const DEFAULT_SORT_DIR: Record<SortColumn, SortDir> = {
    filename: 'asc',
    description: 'asc',
    library: 'asc',
    source: 'asc',
    category: 'asc',
    duration: 'desc',
    popularity: 'desc',
    channels: 'desc',
    sample_rate: 'desc',
    filesize: 'desc'
  }

  function toggleSort(col: SortColumn): void {
    const mode = similarity()
    if (mode) {
      const direction = mode.sortBy === col && mode.sortDir === 'asc' ? 'desc' : mode.sortBy === col ? 'asc' : DEFAULT_SORT_DIR[col]
      if (mode.kind === 'text' && mode.page) { void loadTextPage('sort', { column: col, direction }); return }
      setSimilarity({ ...mode, sortBy: col, sortDir: direction }); applySimilarityOrder(); return
    }
    if (sortBy() === col) {
      const nextDir = sortDir() === 'asc' ? 'desc' : 'asc'
      setSortDir(nextDir)
      try {
        localStorage.setItem('slipsound:sortby', col)
        localStorage.setItem('slipsound:sortdir', nextDir)
      } catch {
        // ignore
      }
    } else {
      setSortBy(col)
      const nextDir = DEFAULT_SORT_DIR[col]
      setSortDir(nextDir)
      try {
        localStorage.setItem('slipsound:sortby', col)
        localStorage.setItem('slipsound:sortdir', nextDir)
      } catch {
        // ignore
      }
    }
  }

  let waveApi: WaveformApi | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let listContainer: HTMLDivElement | undefined
  let libraryWorkspace: HTMLDivElement | undefined
  let webWorkspace: HTMLElement | undefined
  let webApi: WebSoundSearchApi | undefined
  let searchInput: HTMLInputElement | undefined

  onMount(() => {
    void refreshRecent().catch(reportCatalogError)
    let checking = false
    const availability = setInterval(async () => {
      const current = folder()
      if (!current || checking) return
      checking = true
      try {
        const online = await window.api.isFolderOnline(current.folder)
        if (folder()?.folder === current.folder && online !== folder()?.online) {
          setFolder((value) => value && { ...value, online })
        }
      } catch {
        // The next check can recover after IPC or filesystem errors.
      } finally {
        checking = false
      }
    }, 5000)
    onCleanup(() => clearInterval(availability))

    onCleanup(connectProToolsProgress())
    onCleanup(window.api.onSoundSpotted((path) => {
      setSpottedPaths((paths) => new Set([...paths, path]))
    }))
    void window.api.getSpottedPaths().then((paths) => {
      setSpottedPaths((current) => new Set([...current, ...paths]))
    }).catch(console.error)
    void window.api.getListenedPaths().then(paths => {
      setListenedPaths(current => new Set([...current, ...paths]))
    }).catch(console.error)
    onCleanup(
      window.api.onPopularityChanged((update) => {
        if (folder()?.folder !== update.folder) return
        const merge = (row: SoundRow): SoundRow =>
          row.path === update.path ? { ...row, popularity: update.popularity } : row
        setResults((rows) => rows.map(merge))
        setMultiSelected((rows) => new Map(Array.from(rows, ([path, row]) => [path, merge(row)])))
        setSimilarity(mode => mode ? { ...mode, ...(mode.kind === 'audio' ? { seed: merge(mode.seed) } : {}), normal: { ...mode.normal, rows: mode.normal.rows.map(merge), dirty: true },
          matches: mode.matches.map(match => ({ ...match, row: merge(match.row) })) } : mode)
        if (similarity()?.sortBy === 'popularity') {
          const mode = similarity()
          if (mode?.kind === 'text' && mode.page) setSimilarity({ ...mode, orderDirty: true })
          else applySimilarityOrder()
        }
        if (!similarity() && shuffleSeed() === undefined && sortBy() === 'popularity') void runSearch(selectedRow()?.path)
      })
    )

    onCleanup(
      window.api.onReindexStart(() => {
        setReindexing(true)
        if (openingCatalog()) { setSettingsSection('library'); setShowSettings(true) }
      })
    )
    onCleanup(
      window.api.onReindexEnd(() => {
        setReindexing(false)
        if (!openingCatalog()) {
          void refreshCurrentCount()
            .then(() => runSearch())
            .catch((error) => reportCatalogError(error))
        }
      })
    )

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keydown', onSearchShortcut, true)
    window.addEventListener('keydown', onSpotShortcut, true)
    window.addEventListener('keydown', onSyncPointShortcut, true)
    window.addEventListener('keydown', onPlaybackShortcut, true)
    onCleanup(() => window.removeEventListener('keydown', onKeyDown))
    onCleanup(() => window.removeEventListener('keydown', onSearchShortcut, true))
    onCleanup(() => window.removeEventListener('keydown', onSpotShortcut, true))
    onCleanup(() => window.removeEventListener('keydown', onSyncPointShortcut, true))
    onCleanup(() => window.removeEventListener('keydown', onPlaybackShortcut, true))
  })

  async function refreshRecent(): Promise<void> {
    setRecent(await window.api.getRecentFolders())
  }

  async function refreshCurrentCount(): Promise<void> {
    const current = await window.api.getCurrentFolder()
    if (current) setFolder(current)
  }

  function reportCatalogError(error: unknown): void {
    showToast({ type: 'error', title: 'Library operation failed', message: String(error) })
  }

  function reportScan(scan: CatalogView['scan']): void {
    if (scan && !scan.complete && !scan.stopped) {
      showToast({
        type: 'info',
        title: 'Scan incomplete',
        message: `${scan.errors} unavailable or unreadable paths. Existing entries were retained.`
      })
    }
  }

  async function changeCatalog(open: () => Promise<CatalogView | null>): Promise<void> {
    if (openingCatalog() || reindexing()) return
    leaveSimilarity(false)
    setOpeningCatalog(true)
    try {
      const result = await open()
      if (result) {
        if (result.folder !== folder()?.folder) {
          searchSeq++
          setResults([])
          setMatchingCount(0)
          setCountPending(false)
          setHasMore(false)
          setMultiSelected(new Map())
        }
        setFolder(result)
        reportScan(result.scan)

        void runSearch()
      }
      await refreshRecent()
    } catch (error) {
      reportCatalogError(error)
    } finally {
      setOpeningCatalog(false)
    }
  }

  function browseCatalog(open: () => Promise<CatalogView | null>): Promise<void> {
    return changeCatalog(async () => {
      const catalog = await open()
      if (catalog) {
        setShowLibraries(false)
        setWebSearch(false)
      }
      return catalog
    })
  }
  async function reconnectLibrary(path: string): Promise<void> {
    if (libraryBusy()) return
    if (folder()?.folder !== path) {
      await changeCatalog(() => window.api.openFolder(path))
      if (folder()?.folder !== path || libraryBusy()) return
    }
    await browseCatalog(() => window.api.reconnectFolder(path))
  }

  const pickFolder = (): Promise<void> => browseCatalog(window.api.pickAndOpenFolder)
  const openRecent = (path: string): Promise<void> =>
    browseCatalog(() => window.api.openFolder(path))

  const libraryBusy = (): boolean =>
    openingCatalog() || reindexing() || directSpotBusy() || syncPointSaving()
  function browseLocalLibraries(): void {
    if (!folder() || webSearch() || libraryBusy() || proToolsProgress()) return
    waveApi?.pause()
    setRowMenu(null)
    setShowLibraries(true)
    void refreshRecent().catch(reportCatalogError)
  }
  async function closeLibrary(): Promise<void> {
    if (libraryBusy()) return
    leaveSimilarity(false)
    setOpeningCatalog(true)
    try {
      waveApi?.pause()
      await window.api.closeFolder()
      setFolder(null)
      setWebSearch(false)
      setShowLibraries(true)
    } catch (error) {
      reportCatalogError(error)
    } finally {
      setOpeningCatalog(false)
    }
  }
  async function removeRecent(path: string): Promise<void> {
    if (libraryBusy()) return
    setOpeningCatalog(true)
    try {
      waveApi?.pause()
      const result = await window.api.removeRecentFolder(path)
      setRecent(result.libraries)
      setFolder(result.current)
      if (result.error) reportCatalogError(result.error)
    } catch (error) {
      reportCatalogError(error)
    } finally {
      setOpeningCatalog(false)
    }
  }

  const currentSearchParams = (): SearchParams => ({
    query: query(),
    channels: channels() && channels() !== 'poly' ? parseInt(channels(), 10) : undefined,
    minChannels: channels() === 'poly' ? 3 : undefined,
    sortBy: shuffleSeed() === undefined ? sortBy() : undefined,
    sortDir: shuffleSeed() === undefined ? sortDir() : undefined,
    shuffleSeed: shuffleSeed()
  })

  let searchSeq = 0
  let selectAllSeq = 0
  let pageSeq = 0

  const similarityReferenceRow = (): SoundRow | null => {
    const menu = rowMenu()
    if (menu) return menu.targets.length === 1 ? menu.targets[0] : null
    return selectedRow() ?? null
  }
  function checkSimilarityReference(): void {
    const row = similarityReferenceRow(), catalog = folder()?.folder, inAudioMode = audioSimilarity(), busy = libraryBusy()
    const check = ++referenceCheck; clearTimeout(referenceTimer)
    if (inAudioMode && !rowMenu()) return
    if (!row || !mediaAvailable(row)) { setSimilarityReference({ available: false, message: 'Select an available clip to find similar sounds.' }); return }
    if (busy) { setSimilarityReference({ available: false, message: 'Wait for the current library operation or Pro Tools transfer to finish.' }); return }
    setSimilarityReference({ available: false, message: 'Checking whether the selected clip has been analyzed…' })
    referenceTimer = setTimeout(async () => {
      try {
        const value = await window.api.similarityReferenceStatus(row.id)
        if (check === referenceCheck && folder()?.folder === catalog) setSimilarityReference(value)
      } catch {
        if (check === referenceCheck && folder()?.folder === catalog) setSimilarityReference({ available: false, message: 'Analysis could not be checked. Wait for the current operation and reselect the clip.' })
      }
    }, 80)
  }
  createEffect(checkSimilarityReference)
  onCleanup(() => { referenceCheck++; clearTimeout(referenceTimer) })
  const similarityUnavailable = (): boolean => !audioSimilarity() && (!mediaAvailable(selectedRow()) || libraryBusy() || !similarityReference().available)
  const similarityHint = (): string => {
    const mode = similarity()
    if (mode?.kind === 'audio') return mode.region
      ? `CLAP Audio Signature ON — Find sounds similar to ${mode.seed.filename}, source region ${similarityRegionLabel(mode.region)}. Only this region was analyzed; saved whole-file signatures stay unchanged. Click to return to normal search.`
      : `CLAP Audio Signature ON — Find sounds similar to ${mode.seed.filename} using its saved audio signature, independently of metadata. Click to return to normal search.`
    const reference = similarityReference()
    return `CLAP Audio Signature — Find sounds similar to the selected clip using its saved audio signature, independently of metadata.${reference.available ? '' : ` ${reference.message}`}`
  }

  const selectedSimilarityPercent = (): string => {
    const mode = similarity()
    if (!mode || mode.pending) return '—'
    const row = selectedRow()
    if (!row) return '—'
    const score = mode.kind === 'audio' && (row.id === mode.seed.id || row.path === mode.seed.path) ? 1 :
      mode.matches.find(match => match.row.id === row.id && match.row.path === row.path)?.score
    if (score === undefined || !Number.isFinite(score)) return '—'
    const clamped = Math.max(0, Math.min(1, score))
    return `${Math.round(clamped * 1000) / 10}%`
  }

  function applySimilarityOrder(preservePath = results()[selected()]?.path): void {
    const mode = similarity()
    if (!mode) return
    if (mode.kind === 'text' && mode.page) {
      const rows = mode.matches.map(match => match.row)
      setResults(rows); setMatchingCount(mode.page.total); setHasMore(mode.page.hasMore); setCountPending(false); setResultOffset(mode.page.offset)
      setSelected(Math.max(0, rows.findIndex(row => row.path === preservePath)))
      return
    }
    const neighbors = mode.matches.map(match => match.row).filter(row => mode.kind === 'text' || (row.id !== mode.seed.id && row.path !== mode.seed.path))
    if (mode.sortBy) neighbors.sort((a, b) => compareSoundRows(a, b, mode.sortBy!, mode.sortDir))
    const rows = mode.kind === 'audio' ? [mode.seed, ...neighbors] : neighbors
    setResults(rows); setMatchingCount(rows.length); setHasMore(false); setCountPending(false); setResultOffset(0)
    setSelected(Math.max(0, rows.findIndex(row => row.path === preservePath)))
  }

  function leaveSimilarity(restore: boolean): void {
    const mode = similarity()
    if (!mode) return
    similarityRequest++; searchSeq++; selectAllSeq++; pageSeq++; macroRunVersion++
    clearTimeout(debounceTimer); waveApi?.pause()
    const normal = mode.normal, seq = searchSeq
    batch(() => {
      setSimilarity(undefined); setSimilarityMessage(''); setLoadingMore(false)
      if (restore) {
        setResults(normal.rows); setResultOffset(normal.offset); setSelected(normal.selected); setMultiSelected(normal.multiple)
        setMatchingCount(normal.total); setHasMore(normal.more); setCountPending(false)
        setVarispeed(normal.rate); setMacroClipGainDb(normal.gain)
      } else { setResults([]); setMatchingCount(0); setHasMore(false); setCountPending(false); setMultiSelected(new Map()) }
    })
    void window.api.cancelSimilaritySearch().catch(() => {})
    if (!restore) return
    requestAnimationFrame(() => { if (!similarity() && seq === searchSeq && listContainer) listContainer.scrollTop = normal.scroll })
    if (normal.counting || normal.dirty) {
      const params = currentSearchParams(), activePath = normal.rows[normal.selected]?.path
      void window.api.search({ ...params, offset: normal.offset, limit: normal.rows.length + 1 }).then(rows => {
        if (seq !== searchSeq || similarity()) return
        setResults(rows.slice(0, normal.rows.length)); setHasMore(rows.length > normal.rows.length)
        setSelected(Math.max(0, rows.slice(0, normal.rows.length).findIndex(row => row.path === activePath)))
      }).catch(console.error)
      setCountPending(true)
      void window.api.count(params).then(count => { if (seq === searchSeq && !similarity()) setMatchingCount(count) })
        .catch(console.error).finally(() => { if (seq === searchSeq && !similarity()) setCountPending(false) })
    }
  }

  async function toggleSimilarity(): Promise<void> {
    if (audioSimilarity()) { leaveSimilarity(true); return }
    const seed = selectedRow()
    if (seed && !similarityUnavailable()) await findSimilar(seed)
  }

  async function findSimilar(seed: SoundRow, region?: TransferRegion): Promise<void> {
    const catalog = folder(), previous = similarity()
    if (!catalog || !mediaAvailable(seed) || libraryBusy() || previous?.pending) return
    const request = ++similarityRequest
    const normal = captureNormalView()
    showSimilarity({ kind: 'audio', request, seed, region, normal, matches: [], pending: true, indexed: previous?.indexed, sortDir: 'desc' },
      region ? 'Analyzing selected region and finding similar sounds…' : 'Finding similar sounds…')
    try {
      const response = region
        ? await window.api.searchSimilarityRegion({ id: seed.id, path: seed.path, region })
        : await window.api.searchSimilarity(seed.id)
      if (similarity()?.request !== request || folder()?.folder !== catalog.folder) return
      setSimilarity(mode => mode ? { ...mode, matches: response.matches, pending: false } : mode)
      setSimilarityMessage(''); applySimilarityOrder()
      rememberSearch({ kind: 'similarity', folder: catalog.folder, path: seed.path, filename: seed.filename, ...(region ? { region } : {}) })
      if (listContainer) listContainer.scrollTop = 0
    } catch (error) {
      if (similarity()?.request !== request) return
      leaveSimilarity(true)
      showToast({ type: 'error', title: 'Find Similar', message: error instanceof Error ? error.message : String(error) })
    }
  }

  function captureNormalView(): NormalView {
    return similarity()?.normal ?? { rows: results(), offset: resultOffset(), selected: selected(), multiple: new Map(multiSelected()),
      total: matchingCount(), more: hasMore(), counting: countPending(), scroll: listContainer?.scrollTop ?? 0,
      rate: varispeed(), gain: macroClipGainDb(), dirty: false }
  }
  function showSimilarity(mode: SimilarView, message: string): void {
    const previous = similarity()
    if (previous?.pending || (previous?.kind === 'text' && previous.page)) void window.api.cancelSimilaritySearch().catch(() => {})
    searchSeq++; selectAllSeq++; pageSeq++; macroRunVersion++; clearTimeout(debounceTimer); waveApi?.pause()
    batch(() => {
      setSimilarity(mode.kind === 'text' ? { ...mode, page: undefined, ranks: new Map(), orderDirty: false } : mode)
      setSimilarityMessage(message); setResults([]); setResultOffset(0); setSelected(0); setMultiSelected(new Map())
      setMatchingCount(0); setHasMore(false); setCountPending(mode.pending); setLoadingMore(false); setVarispeed(1); setMacroClipGainDb(0)
    })
  }
  function enterTextSimilarity(text = ''): void {
    if (!folder() || webSearch() || libraryBusy() || proToolsProgress()) return
    const normal = captureNormalView(), indexed = similarity()?.indexed
    showSimilarity({ kind: 'text', text, executed: false, normal, indexed, request: ++similarityRequest,
      matches: [], pending: false, sortDir: 'desc' }, '')
    requestAnimationFrame(() => { if (textSimilarity() && !webSearch()) searchInput?.focus() })
  }
  function editLocalSearch(text: string): void {
    const mode = similarity()
    if (mode?.kind === 'text') {
      showSimilarity({ ...mode, text, request: ++similarityRequest, matches: [], pending: false, executed: false, sortBy: undefined, sortDir: 'desc' }, '')
    } else { setMacroClipGainDb(0); setQuery(text) }
  }
  async function searchClapText(): Promise<SoundRow[] | undefined> {
    const previous = similarity(), catalog = folder()
    if (previous?.kind !== 'text' || previous.pending || !catalog || webSearch() || libraryBusy() || proToolsProgress()) return
    let text: string
    try { text = clapTextQuery(previous.text) }
    catch (error) { showToast({ type: 'warning', title: 'CLAP Text Search', message: String(error) }); return }
    const request = ++similarityRequest
    showSimilarity({ ...previous, text, request, matches: [], pending: true, executed: true, sortBy: undefined, sortDir: 'desc' }, 'Searching audio from the description…')
    try {
      const response = await window.api.searchTextSimilarity(text)
      if (similarity()?.request !== request || folder()?.folder !== catalog.folder) return
      setSimilarity(mode => mode?.kind === 'text' ? { ...mode, matches: response.matches, pending: false, page: response.page,
        ranks: new Map(response.matches.map((match, i) => [match.row.id, match.position ?? i])) } : mode)
      setSimilarityMessage(''); applySimilarityOrder()
      rememberSearch({ kind: 'clap-text', folder: catalog.folder, query: text })
      if (listContainer) listContainer.scrollTop = 0
      return results()
    } catch (error) {
      if (similarity()?.request !== request) return
      const message = error instanceof Error ? error.message : String(error)
      setSimilarity(mode => mode ? { ...mode, pending: false } : mode)
      setCountPending(false); setSimilarityMessage(message)
      showToast({ type: 'error', title: 'CLAP Text Search', message })
    }
    return undefined
  }
  async function loadTextPage(action: 'append' | 'prepend' | 'start' | 'end' | 'sort',
    sorting?: { column?: SortColumn; direction: SortDir }, selectPrevious = false): Promise<void> {
    const initial = similarity()
    if (initial?.kind !== 'text' || !initial.page || initial.pending || !folder()) return
    if ((action === 'append' || action === 'prepend') && loadingMore()) return
    if (action === 'append' && !initial.page.hasMore) return
    if (action === 'prepend' && !initial.page.offset) return
    const seq = searchSeq, page = ++pageSeq, session = initial.page.session
    const sortBy = action === 'sort' ? sorting?.column : initial.sortBy
    const sortDir = action === 'sort' ? sorting?.direction ?? 'desc' : initial.sortDir
    if (action === 'sort') {
      selectAllSeq++; setSelectionProgress(undefined)
      setSimilarity({ ...initial, sortBy, sortDir, orderDirty: false })
    }
    setLoadingMore(true)
    try {
      const response = await window.api.similarityPage({ session, sortBy, sortDir,
        ...(action === 'start' || action === 'end' ? { edge: action } :
          { offset: action === 'append' ? initial.page.nextOffset : action === 'prepend' ? Math.max(0, initial.page.offset - LIBRARY_PAGE_SIZE) : 0 }),
        refresh: action === 'sort', limit: LIBRARY_PAGE_SIZE })
      const current = similarity()
      if (seq !== searchSeq || page !== pageSeq || current?.kind !== 'text' || current.request !== initial.request || current.page?.session !== session) return
      const selectedPath = selectedRow()?.path, top = listContainer?.scrollTop ?? 0
      const ranks = action === 'sort' ? new Map<number, number>() : current.ranks ?? new Map<number, number>()
      for (const [i, match] of response.matches.entries()) ranks.set(match.row.id, match.position ?? response.page.offset + i)
      let matches = response.matches, info = response.page
      if (action === 'append') {
        if (response.page.offset !== current.page.nextOffset) throw new Error('CLAP results page did not advance correctly.')
        matches = [...current.matches, ...response.matches]
        info = { ...response.page, offset: current.page.offset }
      } else if (action === 'prepend') {
        matches = [...response.matches, ...current.matches]
        info = { ...response.page, nextOffset: current.page.nextOffset, hasMore: current.page.hasMore }
      }
      batch(() => {
        setSimilarity({ ...current, matches, page: info, ranks, sortBy, sortDir, orderDirty: action === 'sort' ? false : current.orderDirty })
        if (action === 'sort') setMultiSelected(new Map())
        applySimilarityOrder(selectedPath)
        if (action === 'end') setSelected(Math.max(0, matches.length - 1))
        else if (action === 'start') setSelected(0)
        else if (action === 'prepend' && selectPrevious) setSelected(Math.max(0, response.matches.length - 1))
      })
      if (action === 'prepend' && listContainer) listContainer.scrollTop = top + response.matches.length * SOUND_ROW_HEIGHT
      if (action === 'start' || action === 'end' || (action === 'prepend' && selectPrevious)) { scrollSelectedIntoView(); auditionSelected() }
      if (action === 'sort' && listContainer) listContainer.scrollTop = 0
    } catch (error) {
      if (seq === searchSeq && page === pageSeq && !openingCatalog()) {
        setHasMore(false)
        showToast({ type: 'error', title: 'CLAP results', message: error instanceof Error ? error.message : String(error) })
      }
    } finally { if (page === pageSeq) setLoadingMore(false) }
  }
  createEffect(() => {
    const mode = similarity()
    if (mode?.kind === 'text' && mode.page && mode.orderDirty && !directSpotBusy() && !loadingMore())
      untrack(() => { void loadTextPage('sort', { column: mode.sortBy, direction: mode.sortDir }) })
  })
  function orderedSelection(rows: SoundRow[]): SoundRow[] {
    const mode = similarity()
    if (!mode) return rows
    if (mode.kind === 'text' && mode.page) {
      return [...rows].sort((a, b) => (mode.ranks?.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (mode.ranks?.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.id - b.id)
    }
    const ids = new Set(rows.map(row => row.id))
    return results().filter(row => ids.has(row.id))
  }
  const similarityOrderTitle = (): string => {
    const mode = similarity()
    if (!mode) return ''
    return similarityMessage() || (mode.kind === 'audio'
      ? `${selectedSimilarityPercent()} similarity to ${mode.seed.filename}. Restore similarity order.`
      : `${selectedSimilarityPercent()} CLAP relevance to “${mode.text}”. Restore relevance order. This score is not a probability.`)
  }
  const similarityEmptyMessage = (): string => {
    const mode = similarity()
    if (!mode) return ''
    if (similarityMessage()) return similarityMessage()
    if (mode.kind === 'audio') return 'No other similar sounds in the analyzed library'
    return mode.executed ? 'No matching analyzed sounds. Try another English description.'
      : 'Describe a sound in English and press Enter. The optional text model is in Settings → Similarity Engine.'
  }
  onMount(() => onCleanup(window.api.onSimilarityProgress(status => {
    setSimilarity(mode => mode && mode.indexed !== status.indexed ? { ...mode, indexed: status.indexed } : mode)
    if (similarity()?.pending && ['search', 'stopping', 'paused'].includes(status.phase)) setSimilarityMessage(status.message)
    if ((!audioSimilarity() || rowMenu()) && (status.phase === 'idle' || (status.scan?.cursor === similarityReferenceRow()?.id && !similarityReference().available))) checkSimilarityReference()
  })))
  onMount(() => onCleanup(window.api.onDuplicateProgress(status => { if (status.phase === 'trash') waveApi?.pause() })))
  onCleanup(() => { similarityRequest++; void window.api.cancelSimilaritySearch().catch(() => {}) })

  function runNewSearch(): Promise<SoundRow[] | undefined> {
    leaveSimilarity(false)
    setShuffleSeed(previous => {
      if (previous === undefined) return undefined
      const next = crypto.getRandomValues(new Uint32Array(1))[0]
      return next === previous ? (previous + 1) >>> 0 : next
    })
    const text = query()
    return runSearch().then(rows => {
      if (rows) rememberSearch(text)
      return rows
    })
  }

  function rememberSearch(entry: SearchHistoryEntry): void {
    const previous = searchHistory(), next = withRecentSearch(previous, entry)
    if (JSON.stringify(next) === JSON.stringify(previous)) return
    setSearchHistory(next)
    try { writeSearchHistory(next) }
    catch {
      if (!historyStorageWarning) {
        historyStorageWarning = true
        showToast({ type: 'warning', title: 'Search history could not be saved', message: 'Recent searches remain available for this session.' })
      }
    }
  }

  async function runHistorySearch(entry: SearchHistoryEntry): Promise<void> {
    if (webSearch() || macroInteraction() || libraryBusy() || proToolsProgress()) return
    if (typeof entry !== 'string' && entry.kind === 'clap-text') {
      if (folder()?.folder !== entry.folder) await openRecent(entry.folder)
      if (folder()?.folder !== entry.folder || webSearch() || showLibraries()) return
      enterTextSimilarity(entry.query)
      void searchClapText()
      return
    }
    if (typeof entry !== 'string') {
      if (folder()?.folder !== entry.folder) await openRecent(entry.folder)
      const catalog = folder(), generation = searchSeq, mode = similarity()
      if (!catalog || catalog.folder !== entry.folder || webSearch() || showLibraries()) return
      try {
        const seed = await window.api.getCatalogSound(entry.folder, entry.path)
        if (folder() !== catalog || searchSeq !== generation || similarity() !== mode || webSearch() ||
            showLibraries() || searchInteraction() || showSettings() || showHelp() || libraryBusy()) return
        if (!seed || !mediaAvailable(seed)) throw new Error('The reference sound is no longer available in this library.')
        await findSimilar(seed, entry.region)
      } catch (error) {
        showToast({ type: 'error', title: 'Similarity history unavailable', message: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    const text = entry
    const catalog = folder()
    if (!catalog || webSearch() || showLibraries() || macroInteraction()) return
    leaveSimilarity(false)
    setMacroClipGainDb(0)
    setQuery(text)
    // As with a macro, submit after query invalidation so short entries run once.
    queueMicrotask(() => {
      if (folder() === catalog && query() === text && !webSearch() && !showLibraries() && !searchInteraction())
        void submitSearch()
    })
  }

  const historyMenuItems = (): MenuItem[] => searchHistory().map((entry, index) => ({
    id: `search-history-item-${index}`,
    label: typeof entry === 'string' ? entry : entry.kind === 'clap-text' ? `CLAP: ${entry.query}` : `Similar: ${entry.filename}${entry.region ? ` · ${similarityRegionLabel(entry.region)}` : ''}`,
    title: typeof entry === 'string' ? entry : entry.kind === 'clap-text' ? `CLAP Text Search: ${entry.query} · ${entry.folder}` : `Find Similar to ${entry.filename}${entry.region ? ` · ${similarityRegionLabel(entry.region)}` : ''} · ${entry.folder}`,
    icon: typeof entry === 'string' ? undefined : entry.kind === 'clap-text' ? ClapTextSearchIcon : Fingerprint,
    onClick: () => { void runHistorySearch(entry) }
  }))

  async function runSearch(preservePath?: string): Promise<SoundRow[] | undefined> {
    leaveSimilarity(true)
    selectAllSeq++
    setSelectionProgress(undefined)
    const seq = ++searchSeq
    pageSeq++
    setLoadingMore(false)
    setResultOffset(0)
    const catalog = folder()
    const params = currentSearchParams()
    setHasMore(false)
    setCountPending(false)
    if (!catalog || !searchReady()) {
      setResults([])
      setMatchingCount(0)
      setMultiSelected(new Map())
      return
    }
    try {
      const firstPage = await window.api.search({ ...params, limit: LIBRARY_PAGE_SIZE + 1, offset: 0 })
      if (seq !== searchSeq) return
      const more = firstPage.length > LIBRARY_PAGE_SIZE
      setHasMore(more)
      setResults(firstPage.slice(0, LIBRARY_PAGE_SIZE))
      setMatchingCount(Math.min(firstPage.length, LIBRARY_PAGE_SIZE))
      setSelected(
        preservePath
          ? Math.max(
              0,
              firstPage.slice(0, LIBRARY_PAGE_SIZE).findIndex((row) => row.path === preservePath)
            )
          : 0
      )
      setMultiSelected(new Map())
      if (listContainer) listContainer.scrollTop = 0
      scrollSelectedIntoView()
      if (more) {
        setCountPending(true)
        // Counting every match must not delay audition or automatic Spot of the
        // first ranked result. Ignore late counts after a newer search.
        void window.api.count(params).then(matching => {
          if (seq === searchSeq) setMatchingCount(matching)
        }).catch(error => {
          if (seq === searchSeq && !openingCatalog()) reportCatalogError(error)
        }).finally(() => {
          if (seq === searchSeq) setCountPending(false)
        })
      }
      return firstPage.slice(0, LIBRARY_PAGE_SIZE)
    } catch (error) {
      if (seq === searchSeq && !openingCatalog()) reportCatalogError(error)
      if (seq === searchSeq) setCountPending(false)
      return undefined
    }
  }

  async function loadMore(): Promise<void> {
    const mode = similarity()
    if (mode?.kind === 'text' && mode.page) { await loadTextPage('append'); return }
    if (loadingMore() || !folder() || !searchReady()) return
    const seq = searchSeq
    const currentResults = results()
    if (!hasMore()) return
    const page = ++pageSeq
    setLoadingMore(true)
    try {
      const nextRows = await window.api.search({
        ...currentSearchParams(),
        limit: LIBRARY_PAGE_SIZE + 1,
        offset: resultOffset() + currentResults.length
      })
      if (seq === searchSeq && page === pageSeq) {
        setHasMore(nextRows.length > LIBRARY_PAGE_SIZE)
        setResults((prev) => [...prev, ...nextRows.slice(0, LIBRARY_PAGE_SIZE)])
      }
    } catch (error) {
      if (seq === searchSeq && page === pageSeq && !openingCatalog()) reportCatalogError(error)
    } finally {
      if (page === pageSeq) setLoadingMore(false)
    }
  }

  async function loadPrevious(selectPrevious = false): Promise<void> {
    const mode = similarity()
    if (mode?.kind === 'text' && mode.page) { await loadTextPage('prepend', undefined, selectPrevious); return }
    if (loadingMore() || !resultOffset() || !folder() || !searchReady()) return
    const seq = searchSeq
    const page = ++pageSeq
    const offset = Math.max(0, resultOffset() - LIBRARY_PAGE_SIZE)
    const limit = resultOffset() - offset
    setLoadingMore(true)
    try {
      const rows = await window.api.search({ ...currentSearchParams(), offset, limit })
      if (seq !== searchSeq || page !== pageSeq) return
      const top = listContainer?.scrollTop ?? 0
      batch(() => {
        setResultOffset(offset)
        setSelected((index) => selectPrevious ? Math.max(0, rows.length - 1) : index + rows.length)
        setResults((previous) => [...rows, ...previous])
      })
      if (listContainer) listContainer.scrollTop = top + rows.length * SOUND_ROW_HEIGHT
      if (selectPrevious) {
        scrollSelectedIntoView()
        auditionSelected()
      }
    } catch (error) {
      if (seq === searchSeq && page === pageSeq && !openingCatalog()) reportCatalogError(error)
    } finally {
      if (page === pageSeq) setLoadingMore(false)
    }
  }

  function auditionSelected(): void {
    if (autoPlay() && multiSelected().size === 0 && !waveApi?.hasRegion?.()) waveApi?.play()
  }

  async function jumpToBoundary(edge: 'start' | 'end'): Promise<void> {
    const mode = similarity()
    if (mode?.kind === 'text' && mode.page) { await loadTextPage(edge); return }
    if (!folder() || !searchReady()) return
    if ((edge === 'start' && resultOffset() === 0) || (edge === 'end' && !hasMore())) {
      pageSeq++
      setLoadingMore(false)
      setSelected(edge === 'start' ? 0 : Math.max(0, results().length - 1))
      scrollSelectedIntoView()
      auditionSelected()
      return
    }
    const seq = searchSeq
    const page = ++pageSeq
    setLoadingMore(true)
    try {
      const boundary = await fetchLibraryBoundary(window.api, currentSearchParams(), edge,
        () => seq !== searchSeq || page !== pageSeq)
      if (!boundary) return
      batch(() => {
        setResultOffset(boundary.offset)
        setResults(boundary.rows)
        setHasMore(boundary.hasMore)
        setMatchingCount(boundary.total)
        setSelected(edge === 'start' ? 0 : Math.max(0, boundary.rows.length - 1))
      })
      scrollSelectedIntoView()
      auditionSelected()
    } catch (error) {
      if (seq === searchSeq && page === pageSeq && !openingCatalog()) reportCatalogError(error)
    } finally {
      if (page === pageSeq) setLoadingMore(false)
    }
  }

  function onListScroll(e: Event): void {
    const el = e.currentTarget as HTMLElement
    const threshold = 200
    if (el.scrollTop < threshold && resultOffset() > 0) {
      void loadPrevious()
      return
    }
    if (el.scrollHeight - el.scrollTop - el.clientHeight < threshold) {
      if (!loadingMore() && hasMore()) {
        loadMore()
      }
    }
  }

  function onRowClick(index: number, e: MouseEvent): void {
    selectAllSeq++
    setSelectionProgress(undefined)
    const row = results()[index]
    if (!row) return

    if (e.shiftKey) {
      const activeIdx = selected()
      const start = Math.min(activeIdx, index)
      const end = Math.max(activeIdx, index)
      const newMap = new Map(multiSelected())
      for (let i = start; i <= end; i++) {
        const r = results()[i]
        if (r) newMap.set(r.path, r)
      }
      setMultiSelected(newMap)
      setSelected(index)
      return
    }

    if (e.ctrlKey || e.metaKey) {
      const activeRow = results()[selected()]
      setMultiSelected((prev) => {
        const next = new Map(prev)
        // The active row is the implicit single selection until multi-selection starts.
        if (!next.size && activeRow && activeRow.path !== row.path) {
          next.set(activeRow.path, activeRow)
        }
        if (next.has(row.path)) {
          next.delete(row.path)
        } else {
          next.set(row.path, row)
        }
        return next
      })
      setSelected(index)
      return
    }

    setMultiSelected(new Map())
    setSelected(index)
    if (autoPlay() && mediaAvailable(row) && !waveApi?.hasRegion?.()) {
      waveApi?.play()
    }
  }

  function onRowDblClick(index: number, e: MouseEvent): void {
    e.stopPropagation()
    setSelected(index)
    if (mediaAvailable(results()[index])) waveApi?.play()
  }

  // ---- Right-click menu on a sound ----
  // Acts on the multi-selection when the clicked sound is part of it, else on that sound.
  function onRowContextMenu(index: number, e: MouseEvent): void {
    e.preventDefault()
    const row = results()[index]
    if (!row) return
    const inSelection = multiSelected().has(row.path)
    if (!inSelection) {
      setMultiSelected(new Map())
      setSelected(index)
    }
    const targets = inSelection ? Array.from(multiSelected().values()) : [row]
    setRowMenu({ x: e.clientX, y: e.clientY, index, targets })
  }

  function openMetadataEditor(index: number, targets?: SoundRow[]): void {
    if (libraryBusy() || showHelp() || showSettings() || searchInteraction() || metadataEditor() || batchMetadataEditor()) return
    const rows = targets ?? (multiSelected().size ? Array.from(multiSelected().values()) :
      results()[index] ? [results()[index]] : [])
    if (!rows.length) return
    waveApi?.pause()
    setRowMenu(null)
    if (rows.length > 1) {
      const ordered = orderedSelection(rows)
      setBatchMetadataEditor({ ids: ordered.map(row => row.id), sortBy: sortBy(), sortDir: sortDir(),
        shuffleSeed: shuffleSeed(), preserveSelectionOrder: !!similarity() })
      return
    }
    const row = rows[0]
    const selectedIndex = results().findIndex(current => current.path === row.path)
    if (selectedIndex >= 0) setSelected(selectedIndex)
    setMultiSelected(new Map())
    setMetadataEditor(row)
  }

  function batchMetadataSaved(): void {
    setBatchMetadataEditor(null)
    setMultiSelected(new Map())
    setResults([])
    void window.api.getSpottedPaths().then(paths => setSpottedPaths(new Set(paths))).catch(console.error)
    void window.api.getListenedPaths().then(paths => {
      setListenedPaths(current => new Set([...current, ...paths]))
    }).catch(console.error)
    void runSearch().catch(reportCatalogError)
  }

  function metadataSaved(row: SoundRow): void {
    setResults(rows => rows.map(current => current.path === row.path ? row : current))
    waveApi?.reload?.()
    setMetadataEditor(null)
    void runSearch(row.path).catch(reportCatalogError)
  }

  const rowMenuItems = (): MenuItem[] => {
    const m = rowMenu()
    if (!m) return []
    const one = m.targets.length === 1 ? m.targets[0] : null
    const selection = waveApi?.getSelection?.()
    const region = one && selection?.path === one.path ? selection.region : undefined
    const n = m.targets.length
    const paths = m.targets.map((r) => r.path)
    return [
      {
        id: 'row-menu-play',
        label: 'Play',
        shortcut: 'Space',
        icon: Play,
        disabled: !one,
        onClick: () => {
          setSelected(m.index)
          waveApi?.play()
        }
      },
      {
        id: 'row-menu-similarity',
        label: 'Find Similar…',
        icon: Fingerprint,
        get title(): string { return one ? similarityReference().message : 'Select one sound to find similar audio.' },
        get disabled(): boolean { return !one || !mediaAvailable(one) || libraryBusy() || !similarityReference().available },
        onClick: () => { if (one) void findSimilar(one) }
      },
      {
        id: 'row-menu-similarity-region', label: 'Find Similar from Selection…', icon: Fingerprint,
        disabled: !one || !region || !mediaAvailable(one) || libraryBusy() || similarity()?.pending === true,
        title: region ? `Analyze only source region ${similarityRegionLabel(region)}; playback effects are excluded.`
          : 'Select a region in this sound’s waveform first.',
        onClick: () => { if (one && region) void findSimilar(one, region) }
      },
      {
        id: 'row-menu-clear-sync-point',
        label: 'Clear Sync Point',
        disabled: libraryBusy() || !m.targets.some(row => row.syncPoint !== undefined),
        onClick: () => { void clearSelectedSyncPoints(m.targets) }
      },
      {
        id: 'row-menu-edit-metadata',
        label: n > 1 ? 'Batch Edit Metadata…' : 'Edit Metadata…',
        shortcut: '⌘I / Ctrl+I',
        icon: Pencil,
        disabled: libraryBusy(),
        onClick: () => {
          openMetadataEditor(m.index, m.targets)
        }
      },
      { id: 'row-menu-div-1', isDivider: true },
      {
        id: 'row-menu-reveal',
        label: 'Reveal in File Manager',
        icon: FolderOpen,
        disabled: !one,
        onClick: () => one && window.api.revealInFolder(one.path)
      },
      {
        id: 'row-menu-copy-path',
        label: one ? 'Copy Path' : `Copy ${n} Paths`,
        icon: Copy,
        onClick: () => {
          void navigator.clipboard.writeText(paths.join('\n'))
          showToast({ type: 'success', title: one ? 'Path copied' : `${n} paths copied` })
        }
      }
    ]
  }

  function clearFilters(): void {
    setQuery('')
    setChannels('')
  }

  const hasActiveFilters = (): boolean => Boolean(query() || channels())

  async function selectAllFiltered(): Promise<void> {
    const mode = similarity()
    if (mode?.kind === 'text' && mode.page) {
      const seq = ++selectAllSeq, session = mode.page.session
      const selected = new Map<string, SoundRow>(), ranks = new Map(mode.ranks)
      setSelectionProgress({ done: 0, total: mode.page.total })
      try {
        let offset = 0
        for (;;) {
          const response: SimilarityResultPage = await window.api.similarityPage({ session, offset, limit: 1000, sortBy: mode.sortBy, sortDir: mode.sortDir })
          const current = similarity()
          if (seq !== selectAllSeq || current?.kind !== 'text' || current.request !== mode.request || current.page?.session !== session) return
          for (const [i, match] of response.matches.entries()) {
            selected.set(match.row.path, match.row); ranks.set(match.row.id, match.position ?? response.page.offset + i)
          }
          setSelectionProgress({ done: selected.size, total: response.page.total })
          if (!response.page.hasMore) break
          if (response.page.nextOffset <= offset) throw new Error('CLAP selection cursor did not advance.')
          offset = response.page.nextOffset
        }
        if (seq === selectAllSeq) {
          setMultiSelected(selected)
          setSimilarity(current => current?.kind === 'text' && current.page?.session === session ? { ...current, ranks } : current)
        }
      } catch (error) {
        if (seq === selectAllSeq) showToast({ type: 'error', title: 'CLAP selection', message: String(error) })
      } finally { if (seq === selectAllSeq) setSelectionProgress(undefined) }
      return
    }
    if (similarity()) { setMultiSelected(new Map(results().map(row => [row.path, row]))); return }
    if (!folder() || !searchReady()) return
    const seq = ++selectAllSeq
    const params = currentSearchParams()
    setSelectionProgress({ done: 0, total: matchingCount() })
    try {
      const all = await fetchAllMatchingSounds(
        window.api,
        params,
        () => seq !== selectAllSeq,
        (done, total) => {
          if (seq === selectAllSeq && (done % 10000 === 0 || done >= total))
            setSelectionProgress({ done, total })
        }
      )
      if (seq === selectAllSeq) {
        setMultiSelected(all)
      }
    } catch {
      // If fetching fails, user keeps the previous selection.
    } finally {
      if (seq === selectAllSeq) setSelectionProgress(undefined)
    }
  }

  const searchSignature = createMemo(() => {
    const { shuffleSeed: seed, ...params } = currentSearchParams()
    // A new seed belongs to a search execution, not its reactive inputs. Numeric
    // seed changes must not schedule a second search or invalidate its macro.
    return JSON.stringify([
      params,
      seed !== undefined,
      folder()?.folder
    ])
  })
  let previousQuery: string | undefined
  let previousCatalogFolder: string | undefined
  createEffect(() => {
    searchSignature()
    if (untrack(similarity)) leaveSimilarity(false)
    const text = query()
    const catalogFolder = folder()?.folder
    if (text !== previousQuery || catalogFolder !== previousCatalogFolder) setMacroClipGainDb(0)
    previousCatalogFolder = catalogFolder
    if (text !== previousQuery) {
      previousQuery = text
      setSubmittedQuery(null)
      setVarispeed(1)
      waveApi?.pause()
    }
    searchSeq++
    selectAllSeq++
    pageSeq++
    setLoadingMore(false)
    setResultOffset(0)
    setSelectionProgress(undefined)
    setHasMore(false)
    setCountPending(false)
    setResults([])
    setMatchingCount(0)
    setMultiSelected(new Map())
    setRowMenu(null)
    clearTimeout(debounceTimer)
    if (!untrack(searchReady)) return
    debounceTimer = setTimeout(() => runNewSearch(), 200)
  })

  function submitSearch(): Promise<SoundRow[] | undefined> {
    if (textSimilarity()) return searchClapText()
    if (!canSearchLibrary(query(), true)) return Promise.resolve(undefined)
    setSubmittedQuery(query())
    clearTimeout(debounceTimer)
    setVarispeed(1)
    waveApi?.pause()
    return runNewSearch()
  }

  function runMacroSearch(macro: SearchMacro): void {
    if (!folder() || webSearch() || showLibraries() || searchInteraction() || directSpotBusy() || proToolsProgress()) return
    leaveSimilarity(false)
    const catalog = folder()
    const term = macro.searchTerm
    const autoSpot = macro.autoSpotMostPopular === true
    const macroVersion = ++macroRunVersion
    batch(() => {
      setQuery(term)
      if (autoSpot) {
        setSortBy('popularity'); setSortDir('desc')
        waveApi?.clearRegion?.()
      }
    })
    // Let the normal query-change effect invalidate old results first, then use
    // the same explicit submission as Enter (including one-to-three character queries).
    queueMicrotask(() => {
      if (macroVersion !== macroRunVersion || folder() !== catalog || query() !== term || webSearch() || showLibraries() ||
          searchInteraction() || directSpotBusy() || proToolsProgress()) return
      // Capture the insertion before the database lookup so a later cursor or
      // session change cannot silently redirect an automatic transfer.
      const initialTarget = autoSpot ? window.api.proToolsSpotTarget() : undefined
      // An empty/cancelled search will not await this read-only inspection.
      void initialTarget?.catch(() => {})
      const mono = sumToMono(), fat = phat(), room = verb(), handles = exportAsRegion()
      const gainDb = validateClipGainDb(macro.clipGainDb)
      setMacroClipGainDb(gainDb)
      const pending = submitSearch()
      const rankingParams = { ...currentSearchParams(), shuffleSeed: undefined, sortBy: 'popularity', sortDir: 'desc', limit: 1, offset: 0 } as const
      const generation = searchSeq
      const signature = searchSignature()
      const isCurrent = (): boolean => macroVersion === macroRunVersion && generation === searchSeq && signature === searchSignature() &&
        folder() === catalog && !webSearch() && !showLibraries() && !searchInteraction() &&
        !showHelp() && !showSettings() && !metadataEditor() && !batchMetadataEditor() &&
        verb() === room && phat() === fat && sumToMono() === mono && exportAsRegion() === handles && varispeed() === 1 && macroClipGainDb() === gainDb
      void pending.then(async rows => {
        if (!autoSpot || !initialTarget || !rows || !isCurrent() || directSpotBusy() || proToolsProgress()) return
        const winner = shuffleSeed() === undefined ? rows[0] : (await window.api.search(rankingParams))[0]
        if (!isCurrent() || directSpotBusy() || proToolsProgress()) return
        if (!winner) {
          showToast({ type: 'info', title: 'No matching sounds', message: 'No sound was sent to Pro Tools.' })
          return
        }
        if (!mediaAvailable(winner)) {
          showToast({ type: 'warning', title: 'Automatic Spot not sent', message: 'The most popular result is unavailable. Reconnect its source media before trying again.' })
          return
        }
        await spotSound(winner, { sourcePath: winner.path, region: macro.spotRegion ?? null, varispeed: 1,
          clipGainDb: gainDb, verb: room, phat: fat, sumToMono: mono, preserveHandles: handles }, { initialTarget, isCurrent })
      }).catch(error => {
        if (isCurrent()) showToast({ type: 'error', title: 'Automatic Spot failed', message: String(error) })
      })
    })
  }

  function onSearchShortcut(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing || e.key.toLowerCase() !== 'f' || e.altKey) return
    const command = e.ctrlKey || e.metaKey
    if (!command && isTextEntry(document.activeElement)) return
    if (showSettings() || showHelp() || searchInteraction() || metadataEditor() || batchMetadataEditor() || proToolsProgress()) return
    if (!webSearch() && audioSimilarity()) leaveSimilarity(true)
    const web = webSearch()
    const input = web ? document.querySelector<HTMLInputElement>('#web-sound-query') : searchInput
    if (!web && showLibraries() && folder()) {
      e.preventDefault()
      e.stopPropagation()
      setShowLibraries(false)
      requestAnimationFrame(() => {
        searchInput?.focus()
        searchInput?.select()
      })
      return
    }
    if (!input?.isConnected || input.disabled) return
    e.preventDefault()
    e.stopPropagation()
    requestAnimationFrame(() => {
      if (input.isConnected && !input.disabled) {
        input.focus()
        input.select()
      }
    })
  }

  function onSpotShortcut(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.shiftKey ||
      !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'b') return
    if ((webSearch() ? !webAsset() : !folder() || showLibraries()) || showSettings() || showHelp() || searchInteraction() ||
      metadataEditor() || batchMetadataEditor() || proToolsProgress() ||
      !directSpotSupported || directSpotBusy()) return
    e.preventDefault()
    e.stopPropagation()
    setRowMenu(null)
    waveApi?.prepareAndSpot?.()
  }

  function onSyncPointShortcut(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing || e.repeat || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key !== ',') return
    if (webSearch() || !folder() || showLibraries() || showSettings() || showHelp() || searchInteraction() ||
        metadataEditor() || batchMetadataEditor() || proToolsProgress() || libraryBusy() || rowMenu()) return
    e.preventDefault()
    e.stopPropagation()
    waveApi?.addSyncPoint?.()
  }

  function onPlaybackShortcut(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing || e.code !== 'Space' ||
        e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTextEntry(document.activeElement)) return
    if (showSettings() || showHelp() || searchInteraction() || metadataEditor() ||
        batchMetadataEditor() || proToolsProgress()) return
    if (!webSearch() && (showLibraries() || !folder())) return
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) waveApi?.togglePlay()
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (showSettings() || showHelp() || searchInteraction() || metadataEditor() || batchMetadataEditor()) return
    const active = document.activeElement
    const isInput = isTextEntry(active)
    if (webSearch()) {
      if (showHelp() || showSettings() || proToolsProgress()) return
      if (!isInput) webApi?.onKeyDown(e)
      return
    }
    if (showLibraries() || !folder()) return

    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'i') {
      e.preventDefault()
      if (!e.repeat) openMetadataEditor(selected())
      return
    }

    if ((e.key === '?' || e.key === 'F1') && !isInput) {
      e.preventDefault()
      setShowHelp((prev) => !prev)
      return
    }

    if (e.altKey && e.key.toLowerCase() === 'a' && !isInput) {
      e.preventDefault()
      toggleAutoPlay()
      return
    }

    if (e.key === 'Escape' && selectionProgress()) {
      e.preventDefault()
      selectAllSeq++
      setSelectionProgress(undefined)
      return
    }

    if (showSettings()) {
      return
    }

    if (e.key === 'Escape' && showHelp()) {
      e.preventDefault()
      setShowHelp(false)
      return
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      pickFolder()
      return
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !isInput) {
      e.preventDefault()
      void selectAllFiltered()
      return
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelected((s) => Math.min(s + 1, results().length - 1))
      scrollSelectedIntoView()
      if (autoPlay() && multiSelected().size === 0 && !waveApi?.hasRegion?.()) waveApi?.play()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (selected() === 0 && resultOffset() > 0) {
        void loadPrevious(true)
        return
      }
      setSelected((s) => Math.max(s - 1, 0))
      scrollSelectedIntoView()
      if (autoPlay() && multiSelected().size === 0 && !waveApi?.hasRegion?.()) waveApi?.play()
    } else if (e.key === 'Home' && !isInput) {
      e.preventDefault()
      if (!e.repeat) void jumpToBoundary('start')
    } else if (e.key === 'End' && !isInput) {
      e.preventDefault()
      if (!e.repeat) void jumpToBoundary('end')
    }
  }

  function scrollSelectedIntoView(): void {
    requestAnimationFrame(() => {
      const list = listContainer
      if (!list) return
      const top = selected() * SOUND_ROW_HEIGHT
      if (top < list.scrollTop) list.scrollTop = top
      else if (top + SOUND_ROW_HEIGHT > list.scrollTop + list.clientHeight)
        list.scrollTop = top + SOUND_ROW_HEIGHT - list.clientHeight
    })
  }

  const mediaAvailable = (row?: SoundRow | null): boolean =>
    !!row && !row.missing && folder()?.online === true

  async function directSpot(region: TransferRegion | null): Promise<void> {
    const internet = webSearch() ? webAsset() : null
    if (!webSearch() && multiSelected().size > 1) {
      const sounds = orderedSelection(Array.from(multiSelected().values()))
      await spotSound(sounds[0], {
        catalogFolder: folder()!.folder, selection: sounds.map(sound => ({ id: sound.id, path: sound.path })),
        sortBy: sortBy(), sortDir: sortDir(), shuffleSeed: shuffleSeed(),
        preserveSelectionOrder: !!similarity(),
        varispeed: varispeed(), preservePitch: preservePitch(), clipGainDb: macroClipGainDb(), verb: verb(), phat: phat(), sumToMono: sumToMono(), preserveHandles: exportAsRegion()
      })
      return
    }
    const row = internet?.row ?? (!webSearch() ? selectedRow() : null)
    if (row)
      await spotSound(row, {
        sourcePath: row.path,
        region,
        varispeed: varispeed(),
        preservePitch: preservePitch(),
        clipGainDb: internet ? 0 : macroClipGainDb(),
        ...(internet ? { webSoundId: internet.sound.id } : {}),
        verb: verb(), phat: phat(), sumToMono: sumToMono(),
        preserveHandles: exportAsRegion()
      })
  }

  async function spotSound(row: SoundRow, request: QuickSpotRequest | QuickSpotSequenceRequest, automatic?: {
    initialTarget: Promise<ProToolsTarget>
    isCurrent: () => boolean
  }): Promise<boolean> {
    const sequence = 'selection' in request
    const internet = !sequence && request.webSoundId !== undefined
    const sounds = sequence ? Array.from(multiSelected().values()) : [row]
    if (sequence && !sounds.every(mediaAvailable)) {
      setDirectSpotError('One or more selected sounds are unavailable. Reconnect their source media before sending the sequence.')
      return false
    }
    if ((internet ? webAsset()?.sound.id !== request.webSoundId || webAsset()?.row.path !== row.path :
      !sounds.every(mediaAvailable)) || directSpotBusy() || syncPointSaving()) return false
    setDirectSpotBusy(true)
    setDirectSpotError('')
    try {
      return await runProToolsOperation(sequence ? `${sounds.length} selected sounds` : row.filename, async (operation) => {
        const initial = automatic ? await automatic.initialTarget : undefined
        operation.signal.throwIfAborted()
        if (automatic && !automatic.isCurrent()) throw new DOMException('The macro search changed.', 'AbortError')
        const target = await window.api.proToolsSpotTarget()
        // A transfer's fresh target takes precedence over an older background read.
        sessionReadVersion++
        setProToolsSessionPath(target.sessionPath ?? null)
        operation.signal.throwIfAborted()
        if (automatic && !automatic.isCurrent()) throw new DOMException('The macro search changed.', 'AbortError')
        if (automatic && (initial?.token !== target.token || initial?.channels !== target.channels)) {
          throw new Error('The Pro Tools target changed during the macro search. No sound was sent.')
        }
        if (!target.name || !target.channels)
          throw new Error('Select one compatible audio track in Pro Tools.')
        if (!target.position)
          throw new Error('Choose an edit cursor or time selection in Pro Tools.')
        for (const sound of sounds) {
          const outputChannels = request.sumToMono ? 1 : sound.channels
          if (!proToolsChannelsCompatible(sound.channels, target.channels, request.sumToMono)) {
            throw new Error(
              `“${target.name}” does not match ${sound.filename}. Select a ${outputChannels}-channel track in Pro Tools.`
            )
          }
        }
        if (uncertainSpot && sounds.some(sound => sound.path === uncertainSpot!.sourcePath) && uncertainSpot.token === target.token) {
          throw new Error(
            'Check the Pro Tools Clip List and timeline for the previous placement before retrying.'
          )
        }
        const result = await operation.remote(async () => {
          if (!sequence) return window.api.quickSpotProTools(request, target.token, operation.id)
          const placed = await window.api.quickSpotSequence(request, target.token, operation.id)
          if (placed.cancelled && placed.completed) showToast({ type: 'info', title: 'Sequence stopped',
            message: `${placed.completed}/${placed.total} clips were placed. Completed placements remain in Pro Tools.` })
          else if (!placed.error && !placed.cancelled) showToast({ type: 'success', title: 'Sequence placed', message: placed.message })
          return placed
        })
        if (result.error) {
          if (!result.retryable) uncertainSpot = { sourcePath: 'failedSourcePath' in result && typeof result.failedSourcePath === 'string' ? result.failedSourcePath : row.path, token: target.token }
          setDirectSpotError(result.error)
          return false
        }
        return !!result.message
      })
    } catch (failure) {
      if (isProToolsCancelled(failure)) return false
      setDirectSpotError(failure instanceof Error ? failure.message : String(failure))
      return false
    } finally {
      setDirectSpotBusy(false)
    }
  }

  const selectedRow = createMemo((): SoundRow | null => results()[selected()] ?? null)

  // Read by native audio/resize callbacks as well as reactive rendering.
  const previewRow = createMemo(() => (mediaAvailable(selectedRow()) ? selectedRow() : null))
  const activePreviewRow = createMemo(() => webSearch() ? webAsset()?.row ?? null : previewRow())

  function updateSyncPointRows(points: ReadonlyMap<string, { id: number; point: SourceSyncPoint | null }>): void {
    const update = (current: SoundRow): SoundRow => {
      const saved = points.get(current.path)
      return saved?.id === current.id ? { ...current, syncPoint: saved.point ?? undefined } : current
    }
    const updateSelection = (rows: Map<string, SoundRow>): Map<string, SoundRow> =>
      new Map([...rows].map(([key, value]) => [key, update(value)]))
    batch(() => {
      setResults(rows => rows.map(update))
      setMultiSelected(updateSelection)
      setSimilarity(view => view ? { ...view, ...(view.kind === 'audio' ? { seed: update(view.seed) } : {}),
        matches: view.matches.map(match => ({ ...match, row: update(match.row) })),
        normal: { ...view.normal, rows: view.normal.rows.map(update), multiple: updateSelection(view.normal.multiple) } } : view)
    })
  }

  async function clearSelectedSyncPoints(rows: SoundRow[]): Promise<void> {
    const catalog = folder()
    if (!catalog || webSearch() || libraryBusy() || !rows.length) return
    setSyncPointSaving(true)
    try {
      await window.api.clearSyncPoints({ folder: catalog.folder, selection: rows.map(({ id, path }) => ({ id, path })) })
      if (folder() === catalog) updateSyncPointRows(new Map(rows.map(row => [row.path, { id: row.id, point: null }])))
    } catch (error) {
      showToast({ type: 'error', title: 'Sync Points not cleared', message: error instanceof Error ? error.message : String(error) })
    } finally { setSyncPointSaving(false) }
  }

  async function changeSyncPoint(path: string, seconds: number | null): Promise<void> {
    const catalog = folder(), row = selectedRow()
    if (!catalog || !row || row.path !== path || webSearch() || multiSelected().size > 1 ||
        libraryBusy() || syncPointSaving()) return
    setSyncPointSaving(true)
    try {
      const syncPoint = await window.api.setSyncPoint({ folder: catalog.folder, id: row.id, path, seconds })
      if (folder() !== catalog) return
      updateSyncPointRows(new Map([[path, { id: row.id, point: syncPoint }]]))
    } catch (error) {
      showToast({ type: 'error', title: 'Sync Point not saved', message: error instanceof Error ? error.message : String(error) })
    } finally { setSyncPointSaving(false) }
  }

  function markListened(path: string): void {
    const internet = webSearch() ? webAsset() : null
    // Keep Internet results recognizable before their managed audio is downloaded again.
    const keys = internet?.row.path === path ? [path, internet.sound.page] : [path]
    const unseen = keys.filter(key => !listenedPaths().has(key))
    if (!unseen.length) return
    setListenedPaths(current => new Set([...current, ...unseen]))
    try { for (const key of unseen) window.api.markSoundListened(key) }
    catch (error) { console.warn('Could not retain listening history for this app session:', error) }
  }

  return (
    <div
      id="app-root"
      class="w-screen h-screen flex flex-col overflow-hidden bg-[var(--bg-main)] text-[var(--text-main)] select-none text-md"
    >
      <ToastContainer />

      {/* Workstation Menubar */}
      <WorkstationMenuBar
        libraryVisible={!webSearch()}
        macros={<Show when={folder() && !showLibraries()}>
          <SearchMacros currentSearch={query()} disabled={directSpotBusy() || !!proToolsProgress()}
            shortcutsDisabled={webSearch() || showHelp() || showSettings() || !!metadataEditor() || !!batchMetadataEditor() || searchInteraction() || !!rowMenu()}
            onRun={runMacroSearch} onInteractionChange={handleMacroInteraction} />
        </Show>}
        navigation={
          <>
            <button
              type="button"
              aria-pressed={!webSearch()}
              class="studio-tab"
              onClick={() => {
                setWebSearch(false)
                setShowLibraries(false)
              }}
            >
              Local
            </button>
            <button
              type="button"
              aria-pressed={webSearch()}
              class="studio-tab"
              onClick={() => {
                waveApi?.pause()
                setShowLibraries(false)
                setWebSearch(true)
              }}
            >
              Internet
            </button>
          </>
        }
        hasFolder={Boolean(folder())}
        sessionPath={proToolsSessionPath()}
        channels={similarity() ? '' : channels()}
        filtersDisabled={!!similarity()}
        hasActiveFilters={hasActiveFilters()}
        onOpenFolder={pickFolder}
        onClearFilters={clearFilters}
        onSetChannels={(ch) => setChannels(ch)}
      />
      <Show when={!webSearch() && (showLibraries() || !folder())}>
        <div class="flex-1 min-h-0 overflow-y-auto dcc-scroll">
          <LocalLibraries
            libraries={recent()}
            current={folder()}
            busy={libraryBusy()}
            onReconnect={(path) => void reconnectLibrary(path)}
            onAdd={() => void pickFolder()}
            onOpen={(path) => void openRecent(path)}
            onRemove={(path) => void removeRecent(path)}
          />
        </div>
      </Show>
      <div ref={element => { webWorkspace = element }} class="flex-1 min-h-0 flex-col" classList={{ flex: webSearch(), hidden: !webSearch() }}>
        <WebSoundSearch active={webSearch()} autoPlay={autoPlay()} spottedPaths={spottedPaths()} listenedPaths={listenedPaths()}
          onSelection={asset => { setWebAsset(asset); setDirectSpotError('') }} onCountChange={setWebCount}
          onNewSearch={() => { setVarispeed(1); waveApi?.pause() }}
          onAudition={force => { if (force || (autoPlay() && !waveApi?.hasRegion?.())) waveApi?.play() }}
          onSpot={() => waveApi?.prepareAndSpot?.()} onApi={api => { webApi = api }}
          onInteractionChange={open => { setWebInteraction(open); macroRunVersion++ }} />
      </div>
      <div
        ref={element => { libraryWorkspace = element }}
        class="flex-1 min-h-0 flex-col"
        classList={{
          flex: !webSearch() && !showLibraries() && !!folder(),
          hidden: webSearch() || showLibraries() || !folder()
        }}
      >
        {/* Main Content Area */}
        <Show when={folder()}>
          {/* Library workspace */}
          <div
            id="app-workspace"
            class="flex flex-1 min-h-0 w-full overflow-hidden relative"
          >
            {/* Library Column: Sound Table + Waveform Drawer */}
            <div
              id="app-library-column"
              class="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative"
            >
              <div class="library-search flex items-center gap-2 shrink-0 border-b border-[var(--border-color)] px-4 py-3">
                <SearchInput
                  id="menubar-search-input"
                  ref={(el) => (searchInput = el)}
                  label={textSimilarity() ? 'CLAP Text Search' : 'Search sounds'}
                  prominent
                  disabled={audioSimilarity()}
                  class="flex-1 min-w-0"
                  value={localSearchText()}
                  error={textSimilarity() ? undefined : searchError()}
                  maxLength={textSimilarity() ? MAX_CLAP_TEXT_LENGTH : undefined}
                  onInput={editLocalSearch}
                  onSubmit={() => { setMacroClipGainDb(0); void submitSearch() }}
                  history={historyMenuItems()}
                  historyDisabled={libraryBusy() || similarity()?.pending === true}
                  onHistoryOpenChange={handleHistoryInteraction}
                  placeholder={textSimilarity() ? 'Describe a sound in English, then press Enter…' : 'Search sounds (4+ characters or Enter)…'}
                  count={{
                    current: results().length,
                    total: countPending() ? undefined : matchingCount()
                  }}
                />
                <Show when={similarity()} keyed>{mode => <button id="library-similarity-order" type="button"
                  class="flex h-10 w-28 shrink-0 flex-col items-center justify-center text-sm leading-tight text-[var(--text-muted)]"
                  title={similarityOrderTitle()}
                  aria-label={similarityOrderTitle()}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ' || event.code === 'Space') event.stopPropagation() }}
                  onClick={() => {
                    const current = similarity()
                    if (current?.kind === 'text' && current.page) void loadTextPage('sort', { direction: 'desc' })
                    else { setSimilarity(value => value ? { ...value, sortBy: undefined, sortDir: 'desc' } : value); applySimilarityOrder() }
                  }}>
                  <span class="max-w-full truncate">{mode.kind === 'text' ? (mode.pending ? 'Searching…' : mode.sortBy ? 'CLAP' : 'CLAP ↓') : mode.pending ? 'Finding similar…' : mode.sortBy ? 'Similarity' : 'Similarity ↓'}</span>
                  <span id="library-similarity-score" class="font-medium tabular-nums text-[var(--text-main)]">{selectedSimilarityPercent()}</span>
                </button>}</Show>
                <Tooltip id="library-find-similar" label="CLAP Audio Signature" text={similarityHint()} disabled={similarityUnavailable()}>
                <IconButton id="library-find-similar" size="lg" class="shrink-0" active={audioSimilarity()}
                  disabled={similarityUnavailable()} aria-label="CLAP Audio Signature" aria-describedby="library-find-similar-tooltip"
                  aria-pressed={audioSimilarity()} aria-busy={audioSimilarity() && similarity()?.pending === true}
                  onClick={() => void toggleSimilarity()}><Fingerprint size={20} class={audioSimilarity() && similarity()?.pending ? 'animate-pulse' : ''} /></IconButton>
                </Tooltip>
                <Tooltip id="library-clap-text" label="CLAP Text Search" disabled={libraryBusy()}
                  text={textSimilarity()
                    ? 'CLAP Text Search ON — Find sounds matching an English description using saved audio signatures, independently of metadata. Type a description and press Enter. Click to return to normal search.'
                    : 'CLAP Text Search — Find sounds matching an English description using saved audio signatures, independently of metadata. Type a description and press Enter. Requires the optional text model in Settings → Similarity Engine.'}>
                  <IconButton id="library-clap-text" size="lg" class="shrink-0" active={textSimilarity()}
                    disabled={libraryBusy()} aria-label="CLAP Text Search" aria-pressed={textSimilarity()}
                    aria-busy={textSimilarity() && similarity()?.pending === true} aria-describedby="library-clap-text-tooltip"
                    onClick={() => { if (textSimilarity()) leaveSimilarity(true); else enterTextSimilarity() }}>
                    <ClapTextSearchIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip id="library-shuffle" label="Randomizer" disabled={!!similarity()}
                  text={similarity() ? 'Randomizer is unavailable during audio similarity or CLAP text search. Turn off the active mode to shuffle normal search results.'
                    : 'Randomizer — Shuffle all matching results, overriding column sorting. Each new search reshuffles. Turn off to restore column order.'}>
                <IconButton
                  id="library-shuffle"
                  size="lg"
                  class="shrink-0"
                  disabled={!!similarity()}
                  active={!similarity() && shuffleSeed() !== undefined}
                  aria-label="Shuffle results"
                  aria-describedby="library-shuffle-tooltip"
                  aria-pressed={!similarity() && shuffleSeed() !== undefined}
                  onClick={() => setShuffleSeed(seed => seed === undefined
                    ? crypto.getRandomValues(new Uint32Array(1))[0] : undefined)}
                >
                  <Shuffle size={22} stroke-width={2} aria-hidden="true" />
                </IconButton>
                </Tooltip>
              </div>

              <SoundTable
                results={results()}
                resultOffset={resultOffset()}
                spottedPaths={spottedPaths()}
                listenedPaths={listenedPaths()}
                emptyMessage={
                  similarity() ? similarityEmptyMessage() : searchError() ||
                  (!searchReady()
                    ? 'Type 4 characters for automatic search, or press Enter to search now'
                    : undefined)
                }
                sourceOnline={folder()?.online === true}
                selected={selected()}
                multiSelected={multiSelected()}
                sortBy={similarity() ? similarity()!.sortBy : shuffleSeed() === undefined ? sortBy() : undefined}
                sortDir={similarity() ? similarity()!.sortDir : sortDir()}
                loadingMore={loadingMore()}
                hasMore={hasMore()}
                countPending={countPending()}
                matchingCount={matchingCount()}
                listContainerRef={(el) => (listContainer = el)}
                onListScroll={onListScroll}
                onToggleSort={toggleSort}
                onRowClick={onRowClick}
                onRowDblClick={onRowDblClick}
                onRowContextMenu={onRowContextMenu}

                formatDuration={formatDuration}
              />
            </div>
          </div>

        </Show>
      </div>
      <Show when={webSearch() || (!showLibraries() && !!folder())}>
          {/* One preview/transfer dock serves Local and Internet media. */}
          <Show when={directSpotError()}>
            <p role="alert" class="px-3 py-1 text-red-300 break-words">
              {directSpotError()}
            </p>
          </Show>
          <WaveformPreview
            spectral={spectral()}
            clipGainDb={webSearch() ? 0 : macroClipGainDb()}
            autoPlay={autoPlay()}
            loopPlayback={loopPlayback()}
            earProtection={earProtection()}
            onToggleEarProtection={toggleEarProtection}
            verb={verb()}
            phat={phat()}
            sumToMono={sumToMono()}
            varispeed={varispeed()}
            preservePitch={preservePitch()}
            onTogglePreservePitch={() => setPreservePitch(value => !value)}
            onVarispeedChange={setVarispeed}
            resizeSpace={webSearch() ? webWorkspace : libraryWorkspace}
            row={activePreviewRow()}
            selectedCount={webSearch() ? webAsset() ? 1 : 0 : multiSelected().size > 0 ? multiSelected().size : selectedRow() ? 1 : 0}
            onApi={(api) => (waveApi = api)}
            onPlaybackStarted={markListened}
            onFindSimilarRegion={webSearch() ? undefined : (row, region) => void findSimilar(row, region)}
            findSimilarBusy={libraryBusy() || similarity()?.pending === true}
            onSyncPointChange={webSearch() ? undefined : changeSyncPoint}
            syncPointBusy={syncPointSaving() || libraryBusy()}
            onDirectSpot={directSpotSupported ? (region) => void directSpot(region) : undefined}
            directSpotBusy={directSpotBusy()}
          />
      </Show>
        {/* Workstation Bottom Status Bar */}
        <WorkstationStatusBar
          phat={phat()}
          verb={verb()}
          verbPreset={verbPreset()}
          onToggleVerb={() => setVerbEnabled(value => !value)}
          onSelectVerb={selectVerb}
          onTogglePhat={() => setPhat(value => !value)}
          spectral={spectral()}
          onToggleSpectral={toggleSpectral}
          folder={webSearch() ? { folder: 'Internet', count: webCount() } : folder()}
          resultsCount={webSearch() ? webCount() : results().length}
          similaritySignatures={webSearch() ? undefined : similarity()?.indexed}
          sumToMono={sumToMono()}
          onSumToMonoChange={setSumToMono}
          exportAsRegion={exportAsRegion()}
          onExportAsRegionChange={setExportAsRegion}
          directSpotBusy={directSpotBusy()}
          multiSelectedCount={webSearch() ? 0 : multiSelected().size}
          selectionProgress={webSearch() ? undefined : selectionProgress()}
          autoPlay={autoPlay()}
          onToggleAutoPlay={toggleAutoPlay}
          loopPlayback={loopPlayback()}
          onToggleLoopPlayback={toggleLoopPlayback}
          onOpenHelp={() => setShowHelp(true)}
          onOpenSettings={() => setShowSettings(true)}
          onOpenLibraries={webSearch() ? undefined : browseLocalLibraries}
          onCloseLibrary={webSearch() ? undefined : () => void closeLibrary()}
          libraryBusy={libraryBusy()}
          selectedRow={webSearch() ? webAsset()?.row ?? null : showLibraries() ? null : selectedRow()}
        />

      <ContextMenu
        id="row-context-menu"
        isOpen={rowMenu() !== null}
        x={rowMenu()?.x ?? 0}
        y={rowMenu()?.y ?? 0}
        items={rowMenuItems()}
        onClose={() => setRowMenu(null)}
      />

      {/* Help Modal Guide */}
      <Show when={metadataEditor()} keyed>
        {row => <MetadataEditor row={row}
          onClose={() => setMetadataEditor(null)} onSaved={metadataSaved} />}
      </Show>
      <Show when={batchMetadataEditor()} keyed>
        {selection => <BatchMetadataEditor selection={selection}
          onClose={() => setBatchMetadataEditor(null)} onSaved={batchMetadataSaved} />}
      </Show>
      <HelpModal isOpen={showHelp()} onClose={() => setShowHelp(false)} />

      {/* Settings: library maintenance, analysis and API credentials. */}
      <SettingsModal isOpen={showSettings()} initialSection={settingsSection()}
        onClose={() => { setShowSettings(false); setSettingsSection(undefined) }} />

      <ProToolsProgressModal />
    </div>
  )
}

export default function App(): JSX.Element {
  return (
    <ThemeProvider>
      <MainWorkstation />
    </ThemeProvider>
  )
}
