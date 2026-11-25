import WebSoundSearch from './components/WebSoundSearch'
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
import SettingsModal from './components/SettingsModal'
import MetadataEditor from './components/MetadataEditor'
import BatchMetadataEditor from './components/BatchMetadataEditor'
import type { BatchMetadataSelection } from '../../shared/batchMetadata'
import type { QuickSpotRequest, TransferRegion } from '../../shared/proTools'
import { fetchAllMatchingSounds } from './selection'
import { ThemeProvider } from './themes/context'
import { WorkstationMenuBar } from './components/workstation/WorkstationMenuBar'
import {
  SoundTable,
  SOUND_TABLE_COLUMNS,
  SOUND_ROW_HEIGHT
} from './components/workstation/SoundTable'
import { WorkstationStatusBar } from './components/workstation/WorkstationStatusBar'
import { LocalLibraries } from './components/workstation/LocalLibraries'
import { ScanningOverlay } from './components/workstation/ScanningOverlay'
import { ToastContainer, showToast } from './components/ui/Toast'
import { SearchInput } from './components/ui/SearchInput'
import { ContextMenu, type MenuItem } from './components/ui/ContextMenu'
import { Copy, FolderOpen, Pencil, Play } from 'lucide-solid'
import {
  connectProToolsProgress,
  isProToolsCancelled,
  runProToolsOperation,
  proToolsProgress
} from './proToolsProgress'
import { ProToolsProgressModal } from './components/ProToolsProgressModal'
import { canSearchLibrary, librarySearchError } from './librarySearch'
import { fetchLibraryBoundary, LIBRARY_PAGE_SIZE } from './libraryPages'

function formatDuration(d?: number | null): string {
  if (d === null || d === undefined || !Number.isFinite(d) || d < 0) return '-'
  const seconds = Math.floor(d)
  const minutes = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0')
  return `${minutes}:${(seconds % 60).toString().padStart(2, '0')}`
}

function formatSize(bytes?: number | null): string {
  if (bytes === null || bytes === undefined) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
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

function MainWorkstation() {
  const [folder, setFolder] = createSignal<CatalogView | null>(null)
  const [recent, setRecent] = createSignal<RecentEntry[]>([])
  const [query, setQuery] = createSignal('')
  const searchError = createMemo(() => librarySearchError(query()))
  const [submittedQuery, setSubmittedQuery] = createSignal<string | null>(null)
  const searchReady = () =>
    canSearchLibrary(query()) || (submittedQuery() === query() && canSearchLibrary(query(), true))
  const [channels, setChannels] = createSignal<string>('')
  const [catId, setCatId] = createSignal('')
  const [metadataProject, setMetadataProject] = createSignal('')
  const [scene, setScene] = createSignal('')
  const [sampleRate, setSampleRate] = createSignal('')
  const [availableOnly, setAvailableOnly] = createSignal(false)
  const [openingCatalog, setOpeningCatalog] = createSignal(false)
  const [results, setResults] = createSignal<SoundRow[]>([])
  const [resultOffset, setResultOffset] = createSignal(0)
  const [spottedPaths, setSpottedPaths] = createSignal<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = createSignal(0)
  const [selectionProgress, setSelectionProgress] = createSignal<{ done: number; total: number }>()
  const [multiSelected, setMultiSelected] = createSignal<Map<string, SoundRow>>(new Map())
  const [preparingWaveforms, setPreparingWaveforms] = createSignal(false)
  const [waveformProgress, setWaveformProgress] = createSignal({ done: 0, total: 0, failed: 0 })
  const [reindexing, setReindexing] = createSignal(false)
  const [progress, setProgress] = createSignal<{ done: number; total: number } | null>(null)
  const [showHelp, setShowHelp] = createSignal(false)
  const [showSettings, setShowSettings] = createSignal(false)
  const [metadataEditor, setMetadataEditor] = createSignal<SoundRow | null>(null)
  const [batchMetadataEditor, setBatchMetadataEditor] = createSignal<BatchMetadataSelection | null>(null)
  const [autoPlay, setAutoPlay] = createSignal(
    localStorage.getItem('slipsound:autoplay') !== 'false'
  )
  const [matchingCount, setMatchingCount] = createSignal(0)
  const [countPending, setCountPending] = createSignal(false)
  const [hasMore, setHasMore] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [showLibraries, setShowLibraries] = createSignal(false)
  const [webSearch, setWebSearch] = createSignal(false)
  const [directSpotAvailable, setDirectSpotAvailable] = createSignal(false)
  const [directSpotBusy, setDirectSpotBusy] = createSignal(false)
  const [directSpotError, setDirectSpotError] = createSignal('')
  const [proToolsSessionPath, setProToolsSessionPath] = createSignal<string | null>(null)
  let sessionReadVersion = 0
  let uncertainSpot: { sourcePath: string; token: string } | undefined
  onMount(() => {
    void window.api.proToolsSpotAvailable().then(setDirectSpotAvailable).catch(console.error)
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
  const [sumToMono, setSumToMono] = createSignal(false)
  const [exportAsRegion, setExportAsRegion] = createSignal(true)
  const [varispeed, setVarispeed] = createSignal(1)
  const storedSortColumn = localStorage.getItem('slipsound:sortby')
  const [sortBy, setSortBy] = createSignal<SortColumn>(
    SOUND_TABLE_COLUMNS.find((column) => column.id === storedSortColumn)?.id ?? 'filename'
  )
  const [sortDir, setSortDir] = createSignal<SortDir>(
    (localStorage.getItem('slipsound:sortdir') as SortDir) || 'asc'
  )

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
    if (sortBy() === col) {
      const nextDir = sortDir() === 'asc' ? 'desc' : 'asc'
      setSortDir(nextDir)
      try {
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

  function toggleAutoPlay(): void {
    setAutoPlay((prev) => {
      const next = !prev
      localStorage.setItem('slipsound:autoplay', String(next))
      return next
    })
  }

  let waveApi: WaveformApi | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let listContainer: HTMLDivElement | undefined
  let libraryWorkspace: HTMLDivElement | undefined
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

    onCleanup(window.api.onWaveformPreparationProgress(setWaveformProgress))
    onCleanup(connectProToolsProgress())
    onCleanup(window.api.onSoundSpotted((path) => {
      setSpottedPaths((paths) => new Set([...paths, path]))
    }))
    void window.api.getSpottedPaths().then((paths) => {
      setSpottedPaths((current) => new Set([...current, ...paths]))
    }).catch(console.error)
    onCleanup(
      window.api.onPopularityChanged((update) => {
        if (folder()?.folder !== update.folder) return
        const merge = (row: SoundRow): SoundRow =>
          row.path === update.path ? { ...row, popularity: update.popularity } : row
        setResults((rows) => rows.map(merge))
        setMultiSelected((rows) => new Map(Array.from(rows, ([path, row]) => [path, merge(row)])))
        if (sortBy() === 'popularity') void runSearch(selectedRow()?.path)
      })
    )

    onCleanup(
      window.api.onReindexStart(() => {
        setReindexing(true)
        setProgress(null)
      })
    )
    onCleanup(
      window.api.onReindexProgress((done, total) => {
        setProgress({ done, total })
      })
    )
    onCleanup(
      window.api.onReindexEnd(() => {
        setReindexing(false)
        setProgress(null)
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
    onCleanup(() => window.removeEventListener('keydown', onKeyDown))
    onCleanup(() => window.removeEventListener('keydown', onSearchShortcut, true))
    onCleanup(() => window.removeEventListener('keydown', onSpotShortcut, true))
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
    if (scan && !scan.complete) {
      showToast({
        type: 'info',
        title: 'Scan incomplete',
        message: `${scan.errors} unavailable or unreadable paths. Existing entries were retained.`
      })
    }
  }

  async function changeCatalog(open: () => Promise<CatalogView | null>): Promise<void> {
    if (openingCatalog() || reindexing()) return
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
  const pickFolder = (): Promise<void> => browseCatalog(window.api.pickAndOpenFolder)
  const openRecent = (path: string): Promise<void> =>
    browseCatalog(() => window.api.openFolder(path))

  const libraryBusy = () =>
    openingCatalog() || reindexing() || preparingWaveforms() || directSpotBusy()
  async function closeLibrary(): Promise<void> {
    if (libraryBusy()) return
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

  async function prepareAllWaveforms(): Promise<void> {
    if (!folder()?.online || preparingWaveforms() || reindexing() || openingCatalog()) return
    setWaveformProgress({ done: 0, total: 0, failed: 0 })
    setPreparingWaveforms(true)
    try {
      const result = await window.api.prepareCatalogWaveforms()
      showToast({
        type: 'info',
        title: result.stopped ? 'Waveform preparation stopped' : 'Waveform preparation complete',
        message: `${result.done - result.failed} ready${result.failed ? ` · ${result.failed} failed` : ''}`
      })
    } catch (error) {
      showToast({ type: 'error', title: 'Waveform preparation failed', message: String(error) })
    } finally {
      setPreparingWaveforms(false)
    }
  }

  async function doReindex(): Promise<void> {
    if (!folder() || openingCatalog() || reindexing()) return
    try {
      reportScan(await window.api.reindex())
    } catch (error) {
      reportCatalogError(error)
    }
  }

  const currentSearchParams = (): SearchParams => ({
    query: query(),
    catId: catId().trim() || undefined,
    project: metadataProject().trim() || undefined,
    scene: scene().trim() || undefined,
    sampleRate: Number(sampleRate()) || undefined,
    availableOnly: availableOnly(),
    channels: channels() && channels() !== 'poly' ? parseInt(channels(), 10) : undefined,
    minChannels: channels() === 'poly' ? 3 : undefined,
    sortBy: sortBy(),
    sortDir: sortDir()
  })

  let searchSeq = 0
  let selectAllSeq = 0
  let pageSeq = 0

  async function runSearch(preservePath?: string): Promise<void> {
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
    if (!catalog || !searchReady() || (params.availableOnly && !catalog.online)) {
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
      if (!more) return
      setCountPending(true)
      const matching = await window.api.count(params)
      if (seq === searchSeq) setMatchingCount(matching)
    } catch (error) {
      if (seq === searchSeq && !openingCatalog()) reportCatalogError(error)
    } finally {
      if (seq === searchSeq) setCountPending(false)
    }
  }

  async function loadMore(): Promise<void> {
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
  const [rowMenu, setRowMenu] = createSignal<{
    x: number
    y: number
    index: number
    targets: SoundRow[]
  } | null>(null)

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
    if (libraryBusy() || showHelp() || showSettings() || metadataEditor() || batchMetadataEditor()) return
    const rows = targets ?? (multiSelected().size ? Array.from(multiSelected().values()) :
      results()[index] ? [results()[index]] : [])
    if (!rows.length) return
    waveApi?.pause()
    setRowMenu(null)
    if (rows.length > 1) {
      setBatchMetadataEditor({ ids: rows.map(row => row.id), sortBy: sortBy(), sortDir: sortDir() })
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
    setCatId('')
    setMetadataProject('')
    setScene('')
    setSampleRate('')
    setAvailableOnly(false)
  }

  const hasActiveFilters = (): boolean =>
    Boolean(
      query() ||
      channels() ||
      catId() ||
      metadataProject() ||
      scene() ||
      sampleRate() ||
      availableOnly()
    )

  async function selectAllFiltered(): Promise<void> {
    if (!folder() || !searchReady() || (availableOnly() && !folder()?.online)) return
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

  const searchSignature = createMemo(() =>
    JSON.stringify([
      currentSearchParams(),
      folder()?.folder,
      availableOnly() ? folder()?.online : undefined
    ])
  )
  let previousQuery: string | undefined
  createEffect(() => {
    searchSignature()
    const text = query()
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
    debounceTimer = setTimeout(() => runSearch(), 200)
  })

  function submitSearch(): void {
    if (!canSearchLibrary(query(), true)) return
    setSubmittedQuery(query())
    clearTimeout(debounceTimer)
    setVarispeed(1)
    waveApi?.pause()
    void runSearch()
  }

  function onSearchShortcut(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing || e.key.toLowerCase() !== 'f' || e.altKey) return
    const command = e.ctrlKey || e.metaKey
    if (!command && isTextEntry(document.activeElement)) return
    if (showSettings() || showHelp() || metadataEditor() || batchMetadataEditor() || proToolsProgress()) return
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
    if (!folder() || webSearch() || showLibraries() || showSettings() || showHelp() ||
      metadataEditor() || batchMetadataEditor() || proToolsProgress() ||
      !directSpotAvailable() || directSpotBusy()) return
    e.preventDefault()
    e.stopPropagation()
    setRowMenu(null)
    waveApi?.prepareAndSpot?.()
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (metadataEditor() || batchMetadataEditor()) return
    if (showLibraries() || !folder()) return
    if (webSearch()) {
      return
    }
    const active = document.activeElement
    const isInput = isTextEntry(active)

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
    } else if (e.code === 'Space' && !isInput) {
      e.preventDefault()
      waveApi?.togglePlay()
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

  const progressPct = (): number => {
    const p = progress()
    if (!p || p.total === 0) return 0
    return Math.round((p.done / p.total) * 100)
  }

  const mediaAvailable = (row?: SoundRow | null): boolean =>
    !!row && !row.missing && folder()?.online === true

  async function directSpot(region: TransferRegion | null): Promise<void> {
    const row = selectedRow()
    if (row)
      await spotSound(row, {
        sourcePath: row.path,
        region,
        varispeed: varispeed(),
        sumToMono: sumToMono(),
        preserveHandles: exportAsRegion()
      })
  }

  async function spotSound(row: SoundRow, request: QuickSpotRequest): Promise<boolean> {
    if (!mediaAvailable(row) || directSpotBusy()) return false
    setDirectSpotBusy(true)
    setDirectSpotError('')
    try {
      return await runProToolsOperation(row.filename, async (operation) => {
        const target = await window.api.proToolsSpotTarget()
        // A transfer's fresh target takes precedence over an older background read.
        sessionReadVersion++
        setProToolsSessionPath(target.sessionPath ?? null)
        operation.signal.throwIfAborted()
        if (!target.name || !target.channels)
          throw new Error('Select one compatible audio track in Pro Tools.')
        if (!target.position)
          throw new Error('Choose an edit cursor or time selection in Pro Tools.')
        const outputChannels = request.sumToMono ? 1 : row.channels
        if (target.channels !== 1 && outputChannels && outputChannels !== target.channels) {
          throw new Error(
            `“${target.name}” does not match this sound. Select a ${outputChannels}-channel track in Pro Tools.`
          )
        }
        if (uncertainSpot?.sourcePath === row.path && uncertainSpot.token === target.token) {
          throw new Error(
            'Check the Pro Tools Clip List and timeline for the previous placement before retrying.'
          )
        }
        const result = await operation.remote(() =>
          window.api.quickSpotProTools(request, target.token, operation.id)
        )
        if (result.error) {
          if (!result.retryable) uncertainSpot = { sourcePath: row.path, token: target.token }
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

  const selectedRow = (): SoundRow | null => {
    return results()[selected()] ?? null
  }

  // Read by native audio/resize callbacks as well as reactive rendering.
  const previewRow = createMemo(() => (mediaAvailable(selectedRow()) ? selectedRow() : null))

  const multiSelectTotalSize = (): number => {
    let sum = 0
    for (const row of multiSelected().values()) {
      sum += row.filesize ?? 0
    }
    return sum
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
        channels={channels()}
        reindexing={reindexing()}
        hasActiveFilters={hasActiveFilters()}
        onOpenFolder={pickFolder}
        onReindex={doReindex}
        onPrepareWaveforms={() => void prepareAllWaveforms()}
        canPrepareWaveforms={
          !!folder()?.online && !preparingWaveforms() && !reindexing() && !openingCatalog()
        }
        onCloseFolder={() => void closeLibrary()}

        onOpenSettings={() => setShowSettings(true)}

        onClearFilters={clearFilters}
        onSetChannels={(ch) => setChannels(ch)}
      />
      <Show when={!webSearch() && (showLibraries() || !folder())}>
        <div class="flex-1 min-h-0 overflow-y-auto dcc-scroll">
          <LocalLibraries
            libraries={recent()}
            current={folder()}
            busy={libraryBusy()}
            onAdd={() => void pickFolder()}
            onOpen={(path) => void openRecent(path)}
            onRemove={(path) => void removeRecent(path)}
            onReconnect={() => void changeCatalog(window.api.reconnectFolder)}
            onReindex={() => void doReindex()}
            onClose={() => void closeLibrary()}
          />
          <Show when={libraryBusy()}>
            <p role="status" class="max-w-4xl mx-auto px-6 pb-3">
              {reindexing()
                ? `Reindexing · ${progress()?.done ?? 0} files checked`
                : 'Updating local libraries…'}
            </p>
          </Show>
          <Show when={folder()}>
            <div
              class="max-w-4xl mx-auto px-6 pb-4 flex flex-wrap gap-3 text-[var(--text-muted)]"
              aria-label="Library search filters"
            >
              <label>
                UCS CatID{' '}
                <input
                  class="bg-[var(--bg-input)] w-24"
                  value={catId()}
                  onInput={(e) => setCatId(e.currentTarget.value)}
                />
              </label>
              <label>
                iXML project{' '}
                <input
                  class="bg-[var(--bg-input)] w-28"
                  value={metadataProject()}
                  onInput={(e) => setMetadataProject(e.currentTarget.value)}
                />
              </label>
              <label>
                iXML scene{' '}
                <input
                  class="bg-[var(--bg-input)] w-20"
                  value={scene()}
                  onInput={(e) => setScene(e.currentTarget.value)}
                />
              </label>
              <label>
                Sample rate{' '}
                <input
                  type="number"
                  min="1"
                  class="bg-[var(--bg-input)] w-24"
                  value={sampleRate()}
                  onInput={(e) => setSampleRate(e.currentTarget.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={availableOnly()}
                  onChange={(e) => setAvailableOnly(e.currentTarget.checked)}
                />{' '}
                Available only
              </label>
            </div>
          </Show>
        </div>
      </Show>
      <div class="flex-1 min-h-0 flex-col" classList={{ flex: webSearch(), hidden: !webSearch() }}>
        <WebSoundSearch active={webSearch()} />
      </div>
      <div
        class="flex-1 min-h-0 flex-col"
        classList={{
          flex: !webSearch() && !showLibraries() && !!folder(),
          hidden: webSearch() || showLibraries() || !folder()
        }}
      >
        {/* Main Content Area */}
        <Show when={folder()}>
          <Show when={preparingWaveforms()}>
            <div class="flex items-center gap-3 px-3 py-1.5 bg-[var(--bg-panel-header)]">
              <span role="status">
                Preparing waveforms · {waveformProgress().done}/{waveformProgress().total || '…'}
                {waveformProgress().failed ? ` · ${waveformProgress().failed} failed` : ''}
              </span>
              <button
                type="button"
                class="underline"
                onClick={() => void window.api.stopWaveformPreparation()}
              >
                Stop
              </button>
            </div>
          </Show>
          {/* Library workspace */}
          <div
            id="app-workspace"
            ref={libraryWorkspace}
            class="flex flex-1 min-h-0 w-full overflow-hidden relative"
          >
            {/* Library Column: Sound Table + Waveform Drawer */}
            <div
              id="app-library-column"
              class="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative"
            >
              {/* Reindex Thin Progress Line */}
              <Show when={reindexing()}>
                <div
                  id="app-reindex-progress"
                  class="h-0.5 w-full bg-[var(--border-color)] overflow-hidden shrink-0"
                >
                  <div
                    class="h-full bg-[var(--accent-color)] transition-all duration-150"
                    style={{ width: `${progressPct()}%` }}
                  />
                </div>
              </Show>

              <div class="library-search shrink-0 border-b border-[var(--border-color)] px-4 py-3">
                <SearchInput
                  id="menubar-search-input"
                  ref={(el) => (searchInput = el)}
                  label="Search sounds"
                  prominent
                  value={query()}
                  error={searchError()}
                  onInput={setQuery}
                  onSubmit={submitSearch}
                  placeholder="Search sounds (4+ characters or Enter)…"
                  count={{
                    current: results().length,
                    total: countPending() ? undefined : matchingCount()
                  }}
                />
              </div>

              <SoundTable
                results={results()}
                resultOffset={resultOffset()}
                spottedPaths={spottedPaths()}
                emptyMessage={
                  searchError() ||
                  (!searchReady()
                    ? 'Type 4 characters for automatic search, or press Enter to search now'
                    : undefined)
                }
                sourceOnline={folder()?.online === true}
                selected={selected()}
                multiSelected={multiSelected()}
                multiSelectTotalSize={multiSelectTotalSize()}
                sortBy={sortBy()}
                sortDir={sortDir()}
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

                onClearMultiSelection={() => setMultiSelected(new Map())}
                formatDuration={formatDuration}
                formatSize={formatSize}
              />
            </div>
          </div>

          {/* Waveform Bottom Dock Panel - Full Width across bottom */}
          <Show when={directSpotError()}>
            <p role="alert" class="px-3 py-1 text-red-300 break-words">
              {directSpotError()}
            </p>
          </Show>
          <WaveformPreview
            autoPlay={autoPlay()}
            sumToMono={sumToMono()}
            onSumToMonoChange={setSumToMono}
            exportAsRegion={exportAsRegion()}
            onExportAsRegionChange={setExportAsRegion}
            varispeed={varispeed()}
            onVarispeedChange={setVarispeed}
            resizeSpace={libraryWorkspace}
            row={previewRow()}
            selectedCount={multiSelected().size > 0 ? multiSelected().size : selectedRow() ? 1 : 0}
            onApi={(api) => (waveApi = api)}
            onDirectSpot={directSpotAvailable() ? (region) => void directSpot(region) : undefined}
            directSpotBusy={directSpotBusy()}
          />
        </Show>

        {/* Workstation Bottom Status Bar */}
        <WorkstationStatusBar
          folder={folder()}
          resultsCount={results().length}
          matchingCount={matchingCount()}
          multiSelectedCount={multiSelected().size}
          selectionProgress={selectionProgress()}
          autoPlay={autoPlay()}
          onToggleAutoPlay={toggleAutoPlay}
          onOpenHelp={() => setShowHelp(true)}
          selectedRow={selectedRow()}
        />
      </div>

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

      {/* Settings Modal (MCP toggle + connection info + Theme selector) */}
      <SettingsModal isOpen={showSettings()} onClose={() => setShowSettings(false)} />

      {/* Indexing Modal Spinner */}
      <ScanningOverlay
        isOpen={reindexing() && !folder()}
        progress={progress()}
        progressPct={progressPct()}
      />
      <ProToolsProgressModal />
    </div>
  )
}

export default function App() {
  return (
    <ThemeProvider>
      <MainWorkstation />
    </ThemeProvider>
  )
}
