import type { WebSoundPage, WebSoundSource } from '../shared/webSounds'
import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  ProToolsPlacement,
  ProToolsTarget,
  QuickSpotRequest,
  ProToolsProgress
} from '../shared/proTools'
import type { CatalogEntry, CatalogView, MediaMetadata, ScanResult } from '../shared/catalog'
import type { WaveformPeaks, WaveformResolution } from '../shared/waveform'
import type { MetadataSaveRequest, MetadataSnapshot } from '../shared/metadataEditing'
import type { BatchMetadataSelection, BatchMetadataStatus, BatchMetadataPage, BatchOperation } from '../shared/batchMetadata'

export type { CatalogView }

export interface SoundRow {
  id: number
  path: string
  filename: string
  popularity: number
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  category_manual: boolean
  metadata?: Pick<MediaMetadata, 'library' | 'source'> & {
    bwf?: Pick<NonNullable<MediaMetadata['bwf']>, 'description'>
  }
  missing?: boolean
}

export type SortColumn =
  | 'filename'
  | 'description'
  | 'library'
  | 'source'
  | 'category'
  | 'duration'
  | 'popularity'
  | 'channels'
  | 'sample_rate'
  | 'filesize'
export type SortDir = 'asc' | 'desc'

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
  pickAndOpenFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:pick-and-open'),
  openFolder: (folder: string): Promise<CatalogView> => ipcRenderer.invoke('folder:open', folder),
  getRecentFolders: (): Promise<RecentEntry[]> => ipcRenderer.invoke('folder:recent'),
  closeFolder: (): Promise<void> => ipcRenderer.invoke('folder:close'),
  removeRecentFolder: (
    folder: string
  ): Promise<{ libraries: RecentEntry[]; current: CatalogView | null; error?: string }> =>
    ipcRenderer.invoke('folder:remove-recent', folder),
  reconnectFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:reconnect'),
  isFolderOnline: (folder: string): Promise<boolean> => ipcRenderer.invoke('folder:online', folder),
  getCurrentFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:current'),
  openLastFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:open-last'),
  reindex: (): Promise<ScanResult> => ipcRenderer.invoke('sounds:reindex'),
  onReindexProgress: (cb: (done: number, total: number) => void): (() => void) => {
    const handler = (_e: unknown, data: { done: number; total: number }): void =>
      cb(data.done, data.total)
    ipcRenderer.on('sounds:reindex-progress', handler)
    return () => ipcRenderer.removeListener('sounds:reindex-progress', handler)
  },
  onPopularityChanged: (
    callback: (update: { folder: string; path: string; popularity: number }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: Parameters<typeof callback>[0]) =>
      callback(update)
    ipcRenderer.on('sounds:popularity-changed', listener)
    return () => ipcRenderer.removeListener('sounds:popularity-changed', listener)
  },
  getSpottedPaths: (): Promise<string[]> => ipcRenderer.invoke('sounds:spotted-paths'),
  onSoundSpotted: (callback: (path: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string) => callback(path)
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
  prepareCatalogWaveforms: (): Promise<{ done: number; failed: number; stopped: boolean }> =>
    ipcRenderer.invoke('waveform:prepare-catalog'),
  stopWaveformPreparation: (): Promise<void> => ipcRenderer.invoke('waveform:stop-preparation'),
  onWaveformPreparationProgress: (
    callback: (progress: { done: number; total: number; failed: number }) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: Parameters<typeof callback>[0]
    ) => callback(progress)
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
  proToolsSpotAvailable: (): Promise<boolean> => ipcRenderer.invoke('protools:spot-available'),
  proToolsSessionPath: (): Promise<string | null> => ipcRenderer.invoke('protools:session-path'),
  proToolsSpotTarget: (): Promise<ProToolsTarget> => ipcRenderer.invoke('protools:spot-target'),
  quickSpotProTools: (
    request: QuickSpotRequest,
    token: string,
    operationId?: string
  ): Promise<ProToolsPlacement> =>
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
