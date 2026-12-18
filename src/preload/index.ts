import type { SourceSyncPoint } from '../shared/syncPoint'
import type { DuplicateSettings, DuplicateStatus, DuplicateGroups, DuplicateMembers, DuplicateTrashRequest, DuplicateTrashResult, DuplicateDefaults } from '../shared/duplicates'
import type { LibraryUpdateSettings, LibraryUpdateStatus } from '../shared/libraryUpdate'
import type { WebSoundPage, WebSoundSource, WebAudioAsset, WebDownloadProgress } from '../shared/webSounds'
import type { FreesoundStatus } from '../shared/freesound'
import type { SimilaritySearch, SimilarityStatus, SimilaritySettings, SimilarityReferenceStatus, SimilarityPageRequest, SimilarityResultPage, SimilarityRegionRequest } from '../shared/similarity'
import { clipboard, contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  ProToolsPlacement,
  ProToolsTarget,
  QuickSpotRequest,
  QuickSpotSequenceRequest,
  ProToolsSequencePlacement,
  ProToolsProgress
} from '../shared/proTools'
import type { CatalogCounts, CatalogEntry, CatalogView, CatalogSoundRow, ScanResult, SortColumn, SortDir } from '../shared/catalog'
import type { WaveformPeaks, WaveformResolution, WaveformPreparationStatus, WaveformPreparationSettings } from '../shared/waveform'
import type { MetadataSaveRequest, MetadataSnapshot } from '../shared/metadataEditing'
import type { BatchMetadataSelection, BatchMetadataStatus, BatchMetadataPage, BatchOperation } from '../shared/batchMetadata'

export type { CatalogView, SortColumn, SortDir }

export type SoundRow = CatalogSoundRow

export interface SearchParams {
  query: string
  channels?: number
  minChannels?: number
  category?: string
  subcategory?: string
  // Only sounds inside this folder (absolute path), including its subfolders.
  folder?: string
  minConfidence?: number
  catId?: string
  project?: string
  scene?: string
  sampleRate?: number
  availableOnly?: boolean
  sortBy?: SortColumn
  sortDir?: SortDir
  shuffleSeed?: number
  limit?: number
  offset?: number
}

export interface CategoryFacet {
  category: string
  subcategory: string | null
  count: number
}

export type RecentEntry = CatalogEntry

export interface McpStatus {
  enabled: boolean
  running: boolean
  port: number | null
  token: string | null
  url: string | null
}

const api = {
  getProToolsAsciiFilenames: (): Promise<boolean> => ipcRenderer.invoke('protools:get-ascii-filenames'),
  setProToolsAsciiFilenames: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('protools:set-ascii-filenames', enabled),
  onSimilaritySettingsProgress: (callback: (message: string) => void): (() => void) => {
    const listener = (_event: unknown, message: string): void => callback(message)
    ipcRenderer.on('similarity:settings-progress', listener)
    return () => ipcRenderer.removeListener('similarity:settings-progress', listener)
  },
  getDuplicateSettings: (): Promise<DuplicateSettings> => ipcRenderer.invoke('duplicates:settings'),
  scanDuplicates: (): Promise<DuplicateStatus> => ipcRenderer.invoke('duplicates:scan'),
  stopDuplicateScan: (): Promise<void> => ipcRenderer.invoke('duplicates:stop'),
  duplicateGroups: (offset = 0, limit = 10): Promise<DuplicateGroups> => ipcRenderer.invoke('duplicates:groups', offset, limit),
  defaultDuplicateSelection: (refreshDates = false): Promise<DuplicateDefaults> => ipcRenderer.invoke('duplicates:defaults', refreshDates),
  cancelDuplicateTrash: (): Promise<void> => ipcRenderer.invoke('duplicates:cancel-trash'),
  duplicateMembers: (key: string, offset = 0, limit = 20): Promise<DuplicateMembers> => ipcRenderer.invoke('duplicates:members', key, offset, limit),
  trashDuplicates: (input: DuplicateTrashRequest): Promise<DuplicateTrashResult> => ipcRenderer.invoke('duplicates:trash', input),
  onDuplicateProgress: (callback: (status: DuplicateStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: DuplicateStatus): void => callback(status)
    ipcRenderer.on('duplicates:progress', listener)
    return () => ipcRenderer.removeListener('duplicates:progress', listener)
  },
  readClipboardText: (): string => clipboard.readText(),
  writeClipboardText: (text: string): void => clipboard.writeText(text),
  pickAndOpenFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:pick-and-open'),
  openFolder: (folder: string): Promise<CatalogView> => ipcRenderer.invoke('folder:open', folder),
  getRecentFolders: (): Promise<RecentEntry[]> => ipcRenderer.invoke('folder:recent'),
  closeFolder: (): Promise<void> => ipcRenderer.invoke('folder:close'),
  removeRecentFolder: (
    folder: string
  ): Promise<{ libraries: RecentEntry[]; current: CatalogView | null; error?: string }> =>
    ipcRenderer.invoke('folder:remove-recent', folder),
  reconnectFolder: (folder: string): Promise<CatalogView | null> => ipcRenderer.invoke('folder:reconnect', folder),
  isFolderOnline: (folder: string): Promise<boolean> => ipcRenderer.invoke('folder:online', folder),
  getCurrentFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:current'),
  getLibraryCounts: (): Promise<{ folder: string; counts: CatalogCounts } | null> => ipcRenderer.invoke('folder:counts'),
  openLastFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:open-last'),
  getLibraryUpdateSettings: (): Promise<LibraryUpdateSettings> => ipcRenderer.invoke('library-update:settings'),
  stopLibraryUpdate: (): Promise<void> => ipcRenderer.invoke('library-update:stop'),
  onLibraryUpdateProgress: (callback: (status: LibraryUpdateStatus) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: LibraryUpdateStatus): void => callback(status)
    ipcRenderer.on('library-update:progress', handler)
    return () => ipcRenderer.removeListener('library-update:progress', handler)
  },
  setSyncPoint: (input: { folder: string; id: number; path: string; seconds: number | null }): Promise<SourceSyncPoint | null> => ipcRenderer.invoke('sounds:set-sync-point', input),
  clearSyncPoints: (input: { folder: string; selection: { id: number; path: string }[] }): Promise<void> => ipcRenderer.invoke('sounds:clear-sync-points', input),
  getCatalogSound: (folder: string, path: string): Promise<SoundRow | null> => ipcRenderer.invoke('sounds:get-by-path', folder, path),
  reindex: (): Promise<ScanResult> => ipcRenderer.invoke('sounds:reindex'),
  onPopularityChanged: (
    callback: (update: { folder: string; path: string; popularity: number }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: Parameters<typeof callback>[0]): void =>
      callback(update)
    ipcRenderer.on('sounds:popularity-changed', listener)
    return () => ipcRenderer.removeListener('sounds:popularity-changed', listener)
  },
  getSpottedPaths: (): Promise<string[]> => ipcRenderer.invoke('sounds:spotted-paths'),
  getListenedPaths: (): Promise<string[]> => ipcRenderer.invoke('sounds:listened-paths'),
  markSoundListened: (path: string): void => ipcRenderer.send('sounds:listened', path),
  onSoundSpotted: (callback: (path: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string): void => callback(path)
    ipcRenderer.on('sounds:spotted', listener)
    return () => ipcRenderer.removeListener('sounds:spotted', listener)
  },
  onReindexStart: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('sounds:reindex-start', handler)
    return () => ipcRenderer.removeListener('sounds:reindex-start', handler)
  },
  onReindexEnd: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('sounds:reindex-end', handler)
    return () => ipcRenderer.removeListener('sounds:reindex-end', handler)
  },
  search: (params: SearchParams): Promise<SoundRow[]> =>
    ipcRenderer.invoke('sounds:search', params),
  similarityStatus: (): Promise<SimilarityStatus> => ipcRenderer.invoke('similarity:status'),
  prepareSimilarity: (): Promise<SimilarityStatus> => ipcRenderer.invoke('similarity:prepare'),
  prepareTextSimilarity: (): Promise<SimilarityStatus> => ipcRenderer.invoke('similarity:prepare-text'),
  getSimilaritySettings: (): Promise<SimilaritySettings> => ipcRenderer.invoke('similarity:settings'),
  scanSimilarity: (): Promise<SimilarityStatus> => ipcRenderer.invoke('similarity:scan'),
  searchSimilarity: (id: number): Promise<SimilaritySearch> => ipcRenderer.invoke('similarity:search', id),
  searchSimilarityRegion: (request: SimilarityRegionRequest): Promise<SimilaritySearch> => ipcRenderer.invoke('similarity:search-region', request),
  searchTextSimilarity: (query: string): Promise<SimilaritySearch> => ipcRenderer.invoke('similarity:search-text', query),
  similarityPage: (request: SimilarityPageRequest): Promise<SimilarityResultPage> => ipcRenderer.invoke('similarity:page', request),
  similarityReferenceStatus: (id: number): Promise<SimilarityReferenceStatus> => ipcRenderer.invoke('similarity:reference-status', id),
  cancelSimilaritySearch: (): Promise<void> => ipcRenderer.invoke('similarity:cancel-search'),
  stopSimilarity: (): Promise<void> => ipcRenderer.invoke('similarity:stop'),
  onSimilarityProgress: (callback: (status: SimilarityStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: SimilarityStatus): void => callback(status)
    ipcRenderer.on('similarity:progress', listener)
    return () => ipcRenderer.removeListener('similarity:progress', listener)
  },
  selectionPage: (params: SearchParams, afterId: number): Promise<SoundRow[]> =>
    ipcRenderer.invoke('sounds:selection-page', params, afterId),
  count: (params: SearchParams): Promise<number> => ipcRenderer.invoke('sounds:count', params),
  getCategoryFacets: (): Promise<CategoryFacet[]> => ipcRenderer.invoke('sounds:category-facets'),
  readMetadata: (path: string): Promise<MetadataSnapshot> => ipcRenderer.invoke('metadata:read', path),
  saveMetadata: (request: MetadataSaveRequest): Promise<SoundRow> => ipcRenderer.invoke('metadata:save', request),
  createMetadataBatch: (id: string, selection: BatchMetadataSelection): Promise<BatchMetadataStatus> =>
    ipcRenderer.invoke('metadata-batch:create', id, selection),
  previewMetadataBatch: (id: string, operations: BatchOperation[]): Promise<BatchMetadataStatus> =>
    ipcRenderer.invoke('metadata-batch:preview', id, operations),
  metadataBatchPage: (id: string, offset: number, filter: 'all' | 'changed' | 'errors'): Promise<BatchMetadataPage> =>
    ipcRenderer.invoke('metadata-batch:page', id, offset, filter),
  saveMetadataBatch: (id: string): Promise<BatchMetadataStatus> => ipcRenderer.invoke('metadata-batch:save', id),
  stopMetadataBatch: (id: string): Promise<void> => ipcRenderer.invoke('metadata-batch:stop', id),
  closeMetadataBatch: (id: string): Promise<BatchMetadataStatus | null> => ipcRenderer.invoke('metadata-batch:close', id),
  onMetadataBatchProgress: (callback: (status: BatchMetadataStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: BatchMetadataStatus): void => callback(status)
    ipcRenderer.on('metadata-batch:progress', listener)
    return () => ipcRenderer.removeListener('metadata-batch:progress', listener)
  },
  // Waveform overview (max amplitude per bucket), computed and cached by the main process.
  getWaveformPeaks: (path: string, resolution?: WaveformResolution): Promise<WaveformPeaks> =>
    ipcRenderer.invoke('waveform:peaks', path, resolution),
  getWaveformPreparationSettings: (): Promise<WaveformPreparationSettings> =>
    ipcRenderer.invoke('waveform:preparation-settings'),
  prepareCatalogWaveforms: (): Promise<WaveformPreparationStatus> =>
    ipcRenderer.invoke('waveform:prepare-catalog'),
  stopWaveformPreparation: (): Promise<void> => ipcRenderer.invoke('waveform:stop-preparation'),
  onWaveformPreparationProgress: (
    callback: (progress: WaveformPreparationStatus) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: Parameters<typeof callback>[0]
    ): void => callback(progress)
    ipcRenderer.on('waveform:preparation-progress', listener)
    return () => ipcRenderer.removeListener('waveform:preparation-progress', listener)
  },
  searchWebSounds: (
    source: WebSoundSource,
    query: string,
    includeBy: boolean,
    page: number
  ): Promise<WebSoundPage> =>
    ipcRenderer.invoke('web-sounds:search', source, query, includeBy, page),
  openWebSound: (url: string): Promise<void> => ipcRenderer.invoke('web-sounds:open', url),
  getWebSources: (): Promise<WebSoundSource[]> => ipcRenderer.invoke('web-sounds:sources'),
  getFreesoundStatus: (): Promise<FreesoundStatus> => ipcRenderer.invoke('api-keys:freesound-status'),
  validateFreesoundKey: (clientId: string, key: string): Promise<FreesoundStatus> => ipcRenderer.invoke('api-keys:freesound-validate', clientId, key),
  removeFreesoundCredentials: (): Promise<FreesoundStatus> => ipcRenderer.invoke('api-keys:freesound-remove'),
  connectFreesound: (): Promise<FreesoundStatus> => ipcRenderer.invoke('api-keys:freesound-connect'),
  finishFreesoundConnection: (url: string): Promise<FreesoundStatus> => ipcRenderer.invoke('api-keys:freesound-finish', url),
  cancelFreesoundConnection: (): Promise<void> => ipcRenderer.invoke('api-keys:freesound-cancel'),
  disconnectFreesound: (): Promise<FreesoundStatus> => ipcRenderer.invoke('api-keys:freesound-disconnect'),
  openFreesoundKeysPage: (): Promise<void> => ipcRenderer.invoke('api-keys:freesound-page'),
  onFreesoundChanged: (callback: (change: { reset: boolean }) => void): (() => void) => {
    const listener = (_event: unknown, change: { reset: boolean }): void => callback(change)
    ipcRenderer.on('api-keys:freesound-changed', listener)
    return () => ipcRenderer.removeListener('api-keys:freesound-changed', listener)
  },
  cancelWebSearch: (): Promise<void> => ipcRenderer.invoke('web-sounds:cancel-search'),
  prepareWebSound: (id: string, requestId: string): Promise<WebAudioAsset> => ipcRenderer.invoke('web-sounds:prepare', id, requestId),
  cancelWebPreparation: (requestId: string): Promise<boolean> => ipcRenderer.invoke('web-sounds:cancel-prepare', requestId),
  releaseWebSelection: (): Promise<void> => ipcRenderer.invoke('web-sounds:release'),
  onWebDownloadProgress: (callback: (progress: WebDownloadProgress) => void): (() => void) => {
    const listener = (_event: unknown, progress: WebDownloadProgress): void => callback(progress)
    ipcRenderer.on('web-sounds:download-progress', listener)
    return () => ipcRenderer.removeListener('web-sounds:download-progress', listener)
  },
  revealInFolder: (path: string): void => ipcRenderer.send('shell:reveal', path),
  audioUrl: (filePath: string): string => {
    // Normalize Windows backslashes to '/' before splitting into segments —
    // splitting a raw "C:\Users\bob\sounds\file.wav" on '/' found nothing to
    // split on, so the whole path (backslashes and all) got encoded as one
    // opaque blob glued directly onto "sound-file://local" with no path
    // separator at all. That produced an unparseable URL and broke audio
    // loading entirely on Windows. Always emit an explicit leading '/' too —
    // the main-process protocol handler already expects and strips a
    // leading slash before a Windows drive letter (e.g. "/C:/...").
    const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '')
    const encoded = normalized
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/')
    return `sound-file://local/${encoded}`
  },
  proToolsSessionPath: (): Promise<string | null> => ipcRenderer.invoke('protools:session-path'),
  proToolsSpotTarget: (): Promise<ProToolsTarget> => ipcRenderer.invoke('protools:spot-target'),
  quickSpotProTools: (
    request: QuickSpotRequest,
    token: string,
    operationId?: string
  ): Promise<ProToolsPlacement> =>
    ipcRenderer.invoke('protools:quick-spot', request, token, operationId),
  quickSpotSequence: (
    request: QuickSpotSequenceRequest,
    token: string,
    operationId?: string
  ): Promise<ProToolsSequencePlacement> =>
    ipcRenderer.invoke('protools:quick-spot', request, token, operationId),
  cancelProToolsOperation: (operationId: string): Promise<boolean> =>
    ipcRenderer.invoke('protools:cancel', operationId),
  onProToolsProgress: (callback: (progress: ProToolsProgress) => void): (() => void) => {
    const listener = (_event: unknown, progress: ProToolsProgress): void => callback(progress)
    ipcRenderer.on('protools:progress', listener)
    return () => ipcRenderer.removeListener('protools:progress', listener)
  },
  getMcpStatus: (): Promise<McpStatus> => ipcRenderer.invoke('mcp:get-status'),
  setMcpEnabled: (enabled: boolean): Promise<McpStatus> =>
    ipcRenderer.invoke('mcp:set-enabled', enabled)
}

contextBridge.exposeInMainWorld('electron', electronAPI)
contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
