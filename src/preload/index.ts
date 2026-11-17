import type { ProjectList, ProjectSettings, SoundProject } from '../shared/projects'
import type { WebSoundPage, WebSoundSource } from '../shared/webSounds'
import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  GainDecision,
  LoudnessMeasurement,
  ProcessingEffects,
  ProcessingPreset,
  ProcessingSettings
} from '../shared/processing'

import type { ProToolsPlacement, ProToolsTarget, ProToolsTransfer, ProToolsTransferRequest, QuickSpotRequest } from '../shared/proTools'
import type { CatalogEntry, CatalogView, MediaMetadata, ScanResult } from '../shared/catalog'
import type { FolderNode } from '../shared/folders'

export type { GainDecision, LoudnessMeasurement, ProcessingEffects, ProcessingPreset, ProcessingSettings }
export type { CatalogView }
export type { FolderNode }

export interface SoundRow {
  id: number
  path: string
  filename: string
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  favorite: boolean
  category_manual: boolean
  metadata?: MediaMetadata
  missing?: boolean
}

export type SortColumn = 'favorite' | 'filename' | 'category' | 'duration' | 'channels' | 'sample_rate' | 'filesize'
export type SortDir = 'asc' | 'desc'

export interface SearchParams {
  query: string
  maxDuration?: number
  channels?: number
  category?: string
  subcategory?: string
  // Only sounds inside this folder (absolute path), including its subfolders.
  folder?: string
  minConfidence?: number
  favoriteOnly?: boolean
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

// Category and favorite state of one sound, as saved for undo/redo.
export interface SoundState {
  path: string
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  category_manual: boolean
  favorite: boolean
}

export interface CategoryFacet {
  category: string
  subcategory: string | null
  count: number
}

export type RecentEntry = CatalogEntry

export type ExportFormat = 'wav' | 'ogg'
export type BitDepth = 16 | 24 | 32
export type NamingMode = 'original' | 'numeric' | 'alpha'

export interface ExportBatchFile {
  sourcePath: string
  start?: number
  end?: number
  name?: string
  excludeFades?: boolean
}

export interface ExportBatchParams {
  files: ExportBatchFile[]
  format: ExportFormat
  sampleRate: number
  bitDepth?: BitDepth
  oggQuality?: number
  naming: NamingMode
  baseName: string
  processing?: ProcessingSettings
}

export interface ExportBatchFileResult {
  sourcePath: string
  destPath?: string
  ok: boolean
  error?: string
}

export interface ExportBatchResult {
  canceled: boolean
  destFolder?: string
  results: ExportBatchFileResult[]
}

export interface RenderRequest {
  sourcePath: string
  start?: number
  end?: number
  processing?: ProcessingSettings
  excludeFades?: boolean
}

export interface RenderResult {
  path: string
  key: string
  name: string
  duration: number | null
  measurement: LoudnessMeasurement | null
  gain: GainDecision | null
}

export interface DragExportFile {
  path: string
  name: string
  size: number
  mtimeMs: number
}

export interface DragFolderInfo {
  folder: string
  isDefault: boolean
  fellBack: boolean
  bitDepth: 16 | 24 | 32
  count: number
  bytes: number
  recent: DragExportFile[]
}

export interface McpStatus {
  enabled: boolean
  running: boolean
  port: number | null
  token: string | null
  url: string | null
}

const api = {
  pickAndOpenFolder: (): Promise<CatalogView | null> =>
    ipcRenderer.invoke('folder:pick-and-open'),
  listProjects: (): Promise<ProjectList> => ipcRenderer.invoke('projects:list'),
  pickProjectFolder: (destination: boolean): Promise<string | null> => ipcRenderer.invoke('projects:pick-folder', destination),
  pickProjectSession: (): Promise<string | null> => ipcRenderer.invoke('projects:pick-session'),
  openProject: (id?: string, settings?: ProjectSettings): Promise<{ project: SoundProject; catalog: CatalogView }> =>
    ipcRenderer.invoke('projects:open', id, settings),
  leaveProject: (): Promise<void> => ipcRenderer.invoke('projects:leave'),
  openFolder: (folder: string): Promise<CatalogView> =>
    ipcRenderer.invoke('folder:open', folder),
  getRecentFolders: (): Promise<RecentEntry[]> => ipcRenderer.invoke('folder:recent'),
  removeRecentFolder: (folder: string): Promise<RecentEntry[]> =>
    ipcRenderer.invoke('folder:remove-recent', folder),
  reconnectFolder: (): Promise<CatalogView | null> => ipcRenderer.invoke('folder:reconnect'),
  isFolderOnline: (folder: string): Promise<boolean> => ipcRenderer.invoke('folder:online', folder),
  getCurrentFolder: (): Promise<CatalogView | null> =>
    ipcRenderer.invoke('folder:current'),
  openLastFolder: (): Promise<CatalogView | null> =>
    ipcRenderer.invoke('folder:open-last'),
  reindex: (): Promise<ScanResult> =>
    ipcRenderer.invoke('sounds:reindex'),
  onReindexProgress: (cb: (done: number, total: number) => void): (() => void) => {
    const handler = (_e: unknown, data: { done: number; total: number }): void => cb(data.done, data.total)
    ipcRenderer.on('sounds:reindex-progress', handler)
    return () => ipcRenderer.removeListener('sounds:reindex-progress', handler)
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
  search: (params: SearchParams): Promise<SoundRow[]> => ipcRenderer.invoke('sounds:search', params),
  count: (params: SearchParams): Promise<number> => ipcRenderer.invoke('sounds:count', params),
  getCategoryFacets: (): Promise<CategoryFacet[]> => ipcRenderer.invoke('sounds:category-facets'),
  getFolderTree: (): Promise<FolderNode | null> => ipcRenderer.invoke('sounds:folder-tree'),
  getSoundStates: (paths: string[]): Promise<SoundState[]> => ipcRenderer.invoke('sounds:states', paths),
  restoreSoundStates: (states: SoundState[]): Promise<void> =>
    ipcRenderer.invoke('sounds:restore-states', states),
  // Waveform overview (max amplitude per bucket), computed and cached by the main process.
  getWaveformPeaks: (path: string): Promise<{ peaks: Float32Array; duration: number | null }> =>
    ipcRenderer.invoke('waveform:peaks', path),
  prepareCatalogWaveforms: (): Promise<{ done: number; failed: number; stopped: boolean }> =>
    ipcRenderer.invoke('waveform:prepare-catalog'),
  stopWaveformPreparation: (): Promise<void> => ipcRenderer.invoke('waveform:stop-preparation'),
  onWaveformPreparationProgress: (callback: (progress: { done: number; total: number; failed: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof callback>[0]) => callback(progress)
    ipcRenderer.on('waveform:preparation-progress', listener)
    return () => ipcRenderer.removeListener('waveform:preparation-progress', listener)
  },
  toggleFavorite: (path: string): Promise<boolean> => ipcRenderer.invoke('sounds:toggle-favorite', path),
  setFavorites: (paths: string[], favorite: boolean): Promise<void> =>
    ipcRenderer.invoke('sounds:set-favorites', paths, favorite),
  setCategory: (path: string, category: string, subcategory: string | null): Promise<void> =>
    ipcRenderer.invoke('sounds:set-category', path, category, subcategory),
  setCategories: (paths: string[], category: string, subcategory: string | null): Promise<void> =>
    ipcRenderer.invoke('sounds:set-categories', paths, category, subcategory),
  clearCategory: (path: string): Promise<void> => ipcRenderer.invoke('sounds:clear-category', path),
  clearCategories: (paths: string[]): Promise<void> => ipcRenderer.invoke('sounds:clear-categories', paths),
  searchWebSounds: (source: WebSoundSource, query: string, includeBy: boolean, page: number): Promise<WebSoundPage> =>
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
  prepareProTools: (request: ProToolsTransferRequest): Promise<ProToolsTransfer | null> =>
    ipcRenderer.invoke('protools:prepare', request),
  proToolsSpotAvailable: (): Promise<boolean> => ipcRenderer.invoke('protools:spot-available'),
  proToolsSpotTarget: (): Promise<ProToolsTarget> => ipcRenderer.invoke('protools:spot-target'),
  quickSpotProTools: (request: QuickSpotRequest, token: string): Promise<ProToolsPlacement> =>
    ipcRenderer.invoke('protools:quick-spot', request, token),
  spotProToolsTransfer: (id: string): Promise<{ message?: string; error?: string; retryable: boolean }> =>
    ipcRenderer.invoke('protools:spot', id),
  revealProToolsTransfer: (id: string): Promise<string> => ipcRenderer.invoke('protools:reveal', id),
  dragProToolsTransfer: (id: string): void => ipcRenderer.send('protools:drag', id),
  onProToolsDragError: (callback: (message: string) => void): (() => void) => {
    const listener = (_event: unknown, message: string): void => callback(message)
    ipcRenderer.on('protools:drag-error', listener)
    return () => ipcRenderer.removeListener('protools:drag-error', listener)
  },
  exportBatch: (params: ExportBatchParams): Promise<ExportBatchResult> =>
    ipcRenderer.invoke('sounds:export-batch', params),
  onExportBatchProgress: (cb: (done: number, total: number) => void): (() => void) => {
    const handler = (_e: unknown, data: { done: number; total: number }): void => cb(data.done, data.total)
    ipcRenderer.on('sounds:export-batch-progress', handler)
    return () => ipcRenderer.removeListener('sounds:export-batch-progress', handler)
  },
  getProcessingCapabilities: (): Promise<{ rubberband: boolean; ebur128: boolean }> =>
    ipcRenderer.invoke('process:capabilities'),
  renderProcessed: (req: RenderRequest): Promise<RenderResult> => ipcRenderer.invoke('process:render', req),
  measureLoudness: (
    req: RenderRequest
  ): Promise<{ measurement: LoudnessMeasurement; gain: GainDecision | null }> =>
    ipcRenderer.invoke('process:measure', req),
  // Copies cached renders into the drag folder and starts the OS drag.
  startDragRendered: (items: Array<{ path: string; name: string }>): void =>
    ipcRenderer.send('drag:start-rendered', items),
  getDragFolderInfo: (): Promise<DragFolderInfo> => ipcRenderer.invoke('drag:info'),
  openDragFolder: (): Promise<string> => ipcRenderer.invoke('drag:open-folder'),
  chooseDragFolder: (): Promise<DragFolderInfo> => ipcRenderer.invoke('drag:choose-folder'),
  resetDragFolder: (): Promise<DragFolderInfo> => ipcRenderer.invoke('drag:reset-folder'),
  setDragBitDepth: (bits: 16 | 24 | 32): Promise<DragFolderInfo> => ipcRenderer.invoke('drag:set-bit-depth', bits),
  clearDragFolder: (): Promise<{ removed: number; info: DragFolderInfo }> => ipcRenderer.invoke('drag:clear'),
  listPresets: (): Promise<ProcessingPreset[]> => ipcRenderer.invoke('presets:list'),
  savePreset: (input: { id?: string; name: string; settings: ProcessingEffects }): Promise<ProcessingPreset[]> =>
    ipcRenderer.invoke('presets:save', input),
  deletePreset: (id: string): Promise<ProcessingPreset[]> => ipcRenderer.invoke('presets:delete', id),
  exportPresets: (): Promise<number | null> => ipcRenderer.invoke('presets:export'),
  importPresets: (): Promise<{ added: number; presets: ProcessingPreset[] } | null> =>
    ipcRenderer.invoke('presets:import'),
  writeTempWav: (data: Uint8Array, stem: string): Promise<string> =>
    ipcRenderer.invoke('sounds:write-temp-wav', data, stem),
  startDrag: (filePaths: string[]): void => ipcRenderer.send('drag:start', filePaths),
  getMcpStatus: (): Promise<McpStatus> => ipcRenderer.invoke('mcp:get-status'),
  setMcpEnabled: (enabled: boolean): Promise<McpStatus> => ipcRenderer.invoke('mcp:set-enabled', enabled),
  getAutoCategorizationEnabled: (): Promise<boolean> =>
    ipcRenderer.invoke('settings:get-auto-categorization'),
  setAutoCategorizationEnabled: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('settings:set-auto-categorization', enabled)
}

contextBridge.exposeInMainWorld('electron', electronAPI)
contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
