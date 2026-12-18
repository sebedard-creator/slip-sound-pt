import { clearSyncPoints, saveSyncPoint, savedSyncPoint } from './syncPoints'
import type { SourceSyncPoint } from '../shared/syncPoint'
import { availableWebSources, isWebSoundPage, searchWebSounds } from './webSounds'
import { beginFreesoundLogin, cancelFreesoundLogin, disconnectFreesound, finishFreesoundLogin,
  freesoundStatus, onFreesoundChanged, removeFreesoundCredentials, validateFreesoundKey } from './freesoundAuth'
import { FREESOUND_KEYS_URL } from '../shared/freesound'
import { cancelWebPreparation, closeWebMedia, prepareWebSound, releaseWebSelection, webSpotSource } from './webMedia'
import { INTERNET_LIBRARY, type WebSoundSource } from '../shared/webSounds'
import { randomUUID } from 'node:crypto'
import { APP_NAME } from '../shared/appInfo'
import { configureApplicationIdentity } from './appIdentity'
import { configureApplicationMenu, configureMacPaste } from './applicationMenu'
import { configureApplicationShutdown } from './applicationShutdown'
import { DuplicateFinder } from './duplicateFinder'
import { similarityIndexPath } from './similarityCache'
import type { DuplicateSettings, DuplicateTrashRequest } from '../shared/duplicates'
import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  WebContents,
  nativeTheme
} from 'electron'
import { join, dirname, relative, sep, isAbsolute } from 'path'
import { access, writeFile } from 'node:fs/promises'
import { constants, existsSync } from 'fs'
import { serveAudioFile } from './audioProtocol'
import { servePreviewAudio } from './previewAudio'
import { serveSpectrogram, suspendSpectralWork, trimSpectralCache } from './spectrogram'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import type { DatabaseSync } from 'node:sqlite'
import icon from '../../resources/icon.png?asset'
import {
  searchSounds,
  countSounds,
  countMatchingSounds,
  getCategoryFacets,
  getSoundByPath,
  orderedSoundSelection,
  openDatabase,
  SearchParams
} from './db'
import { LibraryUpdate, libraryOfflineReason } from './indexer'
import type { LibraryUpdateSettings } from '../shared/libraryUpdate'
import { beginSpotPopularity } from './popularity'
import { getSessionAudioFolder } from './proToolsSession'
import {
  prepareProToolsTransfer,
  validateProToolsTransfer,
  validateTransferTarget
} from './proToolsTransfer'
import { ProToolsOperation, type ProToolsWork } from './proToolsOperation'
import { ProToolsBridge } from './proToolsBridge'
import { spotSequence } from './proToolsSequence'
import type { IpcMainInvokeEvent } from 'electron'
import {
  SESSION_BIT_DEPTHS,
  SESSION_SAMPLE_RATES,
  proToolsFillFrames,
  isConfirmedPlacement,
  proToolsChannelsCompatible,
  type ProToolsPlacement,
  type ProToolsTarget,
  type ProToolsTransfer,
  type ProToolsTransferRequest,
  type QuickSpotRequest,
  type QuickSpotSequenceRequest,
  type ProToolsSequenceCursor
} from '../shared/proTools'
import { getWaveformPeaks, trimPeaksCache, suspendWaveformWork } from './peaks'
import type { WaveformResolution, WaveformPreparationSettings } from '../shared/waveform'
import { WaveformPreparation } from './waveformPreparation'

import {
  activateCatalog,
  catalogOnline,
  catalogView,
  deleteCatalog,
  hideCatalog,
  listCatalogs,
  reconnectCatalog,
  type OpenCatalog
} from './catalogs'
import { closeCatalogReaders, readCatalog } from './catalogReaders'
import type { CatalogCounts, CatalogView, ScanResult } from '../shared/catalog'
import { getMcpEnabled, setMcpEnabled, getProToolsAsciiFilenames, setProToolsAsciiFilenames } from './prefs'
import { exportNamedAudio, getFfmpegPath } from './export'
import { SimilarityLab } from './similarity'
import type { SimilaritySettings, SimilarityReferenceStatus } from '../shared/similarity'
import { confirmLibraryRemoval } from './libraryConfirmation'
import { readEditableMetadata, recoverMetadataEdits, saveEditableMetadata } from './metadataEditor'
import type { MetadataSaveRequest } from '../shared/metadataEditing'
import { MetadataBatch } from './batchMetadata'
import type { BatchMetadataSelection, BatchMetadataStatus } from '../shared/batchMetadata'
import { startMcpServer, McpServerHandle, McpDeps } from './mcp/server'
import { writeMcpConnectionInfo, clearMcpConnectionInfo } from './mcp/connectionInfo'

function suspendVisualWork(): () => void {
  const resumeSimilarity = similarityLab?.lab.suspend()
  const resumePeaks = suspendWaveformWork(), resumeSpectral = suspendSpectralWork()
  return () => { resumePeaks(); resumeSpectral(); resumeSimilarity?.() }
}

// One writer owns each local catalog and its scan lifecycle.
configureApplicationIdentity()
if (!app.requestSingleInstanceLock()) app.quit()

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'sound-file',
    privileges: {
      standard: true,
      stream: true,
      bypassCSP: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

let currentDb: DatabaseSync | null = null
let currentFolder: string | null = null
let mainWindow: BrowserWindow | null = null
// Session-only history survives macOS window closure, but never an app restart.
const spottedPaths = new Set<string>()
const listenedPaths = new Set<string>()
let mcpHandle: McpServerHandle | null = null
let releaseFreesoundEvents: (() => void) | undefined

let currentCatalog: OpenCatalog | null = null
let similarityLab: { catalog: OpenCatalog; folder: string; identity: string; lab: SimilarityLab } | undefined
let duplicateFinder: DuplicateFinder | undefined
function currentDuplicateFinder(): DuplicateFinder {
  if (isQuitting() || !currentCatalog || catalogBusy || metadataWriting || spotting) throw new Error('Open a Local library and wait for the current operation.')
  if (!duplicateFinder) {
    const bin = getFfmpegPath(), catalog = currentCatalog
    if (!bin) throw new Error('FFmpeg is unavailable.')
    const finder = new DuplicateFinder(catalog, bin, similarityIndexPath(similarityStorage(), catalog.filename), status => {
      const target = mainWindow?.webContents
      if (currentCatalog === catalog && duplicateFinder === finder && target && !target.isDestroyed()) target.send('duplicates:progress', status)
    }, path => shell.trashItem(path))
    duplicateFinder = finder
  }
  return duplicateFinder
}
async function closeDuplicateFinder(): Promise<void> { await duplicateFinder?.close(); duplicateFinder = undefined }
function currentSimilarity(sender: WebContents): SimilarityLab {
  if (isQuitting()) throw new Error('The application is shutting down.')
  if (!currentCatalog || catalogBusy || metadataWriting || spotting) throw new Error('Open an available local library and wait for current operations to finish.')
  const ffmpeg = getFfmpegPath()
  if (!ffmpeg) throw new Error('FFmpeg is unavailable.')
  if (similarityLab?.catalog !== currentCatalog || similarityLab.folder !== currentCatalog.source.folder || similarityLab.identity !== currentCatalog.source.identity) {
    void similarityLab?.lab.close()
    const catalog = currentCatalog
    const lab = new SimilarityLab(catalog, similarityStorage(), ffmpeg, status => {
      const target = mainWindow?.webContents ?? sender
      if (currentCatalog === catalog && similarityLab?.lab === lab && !target.isDestroyed()) target.send('similarity:progress', status)
    }, message => {
      const target = mainWindow?.webContents ?? sender
      if (currentCatalog === catalog && similarityLab?.lab === lab && !target.isDestroyed()) target.send('similarity:settings-progress', message)
    })
    similarityLab = { catalog, folder: catalog.source.folder, identity: catalog.source.identity, lab }
  }
  return similarityLab.lab
}
let waveformPreparation: WaveformPreparation | undefined
function currentWaveformPreparation(): WaveformPreparation {
  if (isQuitting()) throw new Error('The application is shutting down.')
  if (!currentCatalog) throw new Error('Open a Local library first.')
  if (!waveformPreparation) {
    const catalog = currentCatalog
    waveformPreparation = new WaveformPreparation(catalog, status => {
      const target = mainWindow?.webContents
      if (currentCatalog === catalog && target && !target.isDestroyed()) target.send('waveform:preparation-progress', status)
    })
  }
  return waveformPreparation
}
async function closeWaveformPreparation(): Promise<void> {
  await waveformPreparation?.stop()
  waveformPreparation = undefined
}
let catalogBusy = false
let metadataWriting = false
let spotting = false
let proToolsBridge: ProToolsBridge | undefined
const webSearches = new Map<number, Map<WebSoundSource, AbortController>>()
function stopWebSearches(owner: number): void {
  for (const controller of webSearches.get(owner)?.values() ?? []) controller.abort()
  webSearches.delete(owner)
}
const catalogStorage = (): string => join(app.getPath('userData'), 'catalogs')
const similarityStorage = (): string => join(app.getPath('userData'), 'similarity')
const metadataRecoveryStorage = (): string => join(app.getPath('userData'), 'metadata-edits')

async function withCatalogOperation<T>(work: () => Promise<T>): Promise<T> {
  if (isQuitting()) throw new Error('The application is shutting down.')
  if (spotting) throw new Error('Wait for the Pro Tools transfer to finish.')
  if (catalogBusy) throw new Error('Wait for the current catalog operation to finish')
  const resumeSimilarity = similarityLab?.lab.suspend()
  catalogBusy = true
  try {
    await duplicateFinder?.stop()
    await waveformPreparation?.stop()
    return await work()
  } finally {
    catalogBusy = false
    resumeSimilarity?.()
  }
}

let libraryUpdate: LibraryUpdate | undefined
function currentLibraryUpdate(): LibraryUpdate {
  if (isQuitting()) throw new Error('The application is shutting down.')
  if (!currentCatalog) throw new Error('Open a Local library first.')
  if (!libraryUpdate) {
    const catalog = currentCatalog
    libraryUpdate = new LibraryUpdate(catalog.db, catalog.source.folder, catalog.source.identity, status => {
      const target = mainWindow?.webContents
      if (currentCatalog === catalog && target && !target.isDestroyed()) target.send('library-update:progress', status)
    })
  }
  return libraryUpdate
}
async function scanCatalog(sender: WebContents, catalog: OpenCatalog): Promise<ScanResult> {
  if (currentCatalog !== catalog) throw new Error('The local library changed.')
  const job = currentLibraryUpdate()
  const send = (channel: string): void => {
    const target = mainWindow?.webContents ?? sender
    if (!target.isDestroyed()) target.send(channel)
  }
  send('sounds:reindex-start')
  try { await job.start(); return job.result() }
  finally { send('sounds:reindex-end') }
}

async function openFolder(folder: string, sender: WebContents): Promise<CatalogView> {
  return withCatalogOperation(async () => {
    const catalog = await activateCatalog(catalogStorage(), folder)
    try {
      if (await catalogOnline(catalog.source)) {
        metadataWriting = true
        try { await recoverMetadataEdits(catalog, metadataRecoveryStorage()) }
        finally { metadataWriting = false }
      }
    } catch (error) {
      catalog.db.close()
      throw error
    }
    await closeCatalogReaders()
    await closeWaveformPreparation()
    await similarityLab?.lab.close(); similarityLab = undefined
    await closeDuplicateFinder()
    libraryUpdate = undefined
    currentDb?.close()
    currentCatalog = catalog
    currentDb = catalog.db
    currentFolder = catalog.source.folder
    if (catalog.db.prepare("SELECT 1 FROM sqlite_master WHERE name='duplicate_trash'").get() &&
        catalog.db.prepare('SELECT 1 FROM duplicate_trash LIMIT 1').get()) {
      // The previous worker is closed; replay only catalog/cache reconciliation.
      const bin = getFfmpegPath()
      if (!bin) throw new Error('FFmpeg is unavailable.')
      duplicateFinder = new DuplicateFinder(catalog, bin, similarityIndexPath(similarityStorage(), catalog.filename), () => {}, path => shell.trashItem(path))
      await duplicateFinder.recover()
      await closeDuplicateFinder()
    }
    const view = await catalogView(catalog)
    if (view.online && view.count === 0) {
      const scan = await scanCatalog(sender, catalog)
      return { ...(await catalogView(catalog)), scan }
    }
    return view
  })
}

async function currentCatalogView(): Promise<CatalogView | null> {
  const catalog = currentCatalog
  if (!catalog) return null
  const count = countSounds(catalog.db)
  const online = await catalogOnline(catalog.source)
  return catalog === currentCatalog ? { folder: catalog.source.folder, count, online } : null
}

async function catalogMediaAvailable(path: string): Promise<boolean> {
  const catalog = currentCatalog
  if (!catalog) return true
  const source = catalog.source
  const rel = relative(source.folder, path)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return true
  const row = getSoundByPath(catalog.db, path)
  return !row?.missing && (await catalogOnline(source))
}

async function requireCatalogMedia(path: string): Promise<void> {
  if (!(await catalogMediaAvailable(path))) throw new Error('This catalog media is unavailable')
}

const mcpDeps: McpDeps = {
  getLibrary: () =>
    currentFolder ? { folder: currentFolder, count: currentDb ? countSounds(currentDb) : 0 } : null,
  openLibrary: (folderPath) => {
    if (!mainWindow) throw new Error('No window available')
    return openFolder(folderPath, mainWindow.webContents)
  },
  getRecentLibraries: () => listCatalogs(catalogStorage()),
  search: (params) => (currentDb ? searchSounds(currentDb, params) : []),
  countMatching: (params) => (currentDb ? countMatchingSounds(currentDb, params) : 0),
  getSound: (path) => (currentDb ? getSoundByPath(currentDb, path) : null),
  getCategoryFacets: () => (currentDb ? getCategoryFacets(currentDb) : []),
  revealInFolder: (path) => shell.showItemInFolder(path),
  exportSound: async (params) => {
    await requireCatalogMedia(params.sourcePath)
    return exportNamedAudio(params, dirname(params.destPath))
  },
  reindex: () =>
    withCatalogOperation(async () => {
      if (!currentCatalog || !mainWindow) throw new Error('No catalog open')
      return scanCatalog(mainWindow.webContents, currentCatalog)
    })
}

async function enableMcp(): Promise<void> {
  if (!getMcpEnabled()) return
  if (mcpHandle) return // already running
  try {
    const handle = await startMcpServer(mcpDeps)
    mcpHandle = handle
    writeMcpConnectionInfo(handle.port, handle.token)
    console.log(`[mcp] listening on http://127.0.0.1:${handle.port}/mcp`)
  } catch (err) {
    console.error('[mcp] failed to start:', err instanceof Error ? err.message : err)
  }
}

async function disableMcp(): Promise<void> {
  if (!mcpHandle) return
  const handle = mcpHandle
  mcpHandle = null
  clearMcpConnectionInfo()
  await handle.stop()
}

function getMcpStatus(): {
  enabled: boolean
  running: boolean
  port: number | null
  token: string | null
  url: string | null
} {
  const enabled = getMcpEnabled()
  return {
    enabled,
    running: !!mcpHandle,
    port: mcpHandle?.port ?? null,
    token: mcpHandle?.token ?? null,
    url: mcpHandle ? `http://127.0.0.1:${mcpHandle.port}/mcp` : null
  }
}

function createWindow(): void {
  if (isQuitting()) return
  mainWindow = new BrowserWindow({
    title: APP_NAME,
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    // Keep native macOS controls in the existing app header without a separate title row.
    titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 12, y: 15 } : undefined,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      backgroundThrottling: false,
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.maximize()
    mainWindow?.show()
  })

  configureMacPaste(mainWindow.webContents)

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })
  const webOwner = mainWindow.webContents.id
  mainWindow.webContents.once('destroyed', () => { stopWebSearches(webOwner); releaseWebSelection(webOwner); cancelFreesoundLogin(webOwner) })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  configureApplicationMenu()
  try { setMcpEnabled(false) }
  catch { console.warn('Could not persist the disabled MCP setting.') }
  try { clearMcpConnectionInfo() }
  catch { console.warn('Could not clear the disabled MCP connection settings.') }
  releaseFreesoundEvents = onFreesoundChanged(reset => {
    if (reset) {
      for (const owner of webSearches.keys()) stopWebSearches(owner)
      if (mainWindow) releaseWebSelection(mainWindow.webContents.id)
    }
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('api-keys:freesound-changed', { reset })
  })
  void trimSpectralCache().catch(() => {})
  nativeTheme.themeSource = 'dark'
  electronApp.setAppUserModelId('com.slipsound.app')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  protocol.handle('sound-file', async (request) => {
    const url = new URL(request.url)
    let filePath = decodeURIComponent(url.pathname)
    if (process.platform === 'win32' && filePath.startsWith('/') && filePath[2] === ':') {
      filePath = filePath.slice(1)
    }
    if (!(await catalogMediaAvailable(filePath))) return new Response(null, { status: 404 })
    const rendererOrigin =
      is.dev && process.env['ELECTRON_RENDERER_URL']
        ? new URL(process.env['ELECTRON_RENDERER_URL']).origin
        : 'null'
    if (url.searchParams.get('preview') === 'spectral')
      return serveSpectrogram(filePath, url.searchParams, request.headers, rendererOrigin, request.signal)
    if (url.searchParams.has('preview')) {
      // Keep ordinary look-ahead reads concurrent; repeatedly interrupting a long
      // analysis for them would prevent it from finishing during playback.
      const resume = url.searchParams.get('priority') === '1' ? suspendVisualWork() : () => {}
      try {
        return await servePreviewAudio(
          filePath,
          url.searchParams,
          request.headers,
          rendererOrigin,
          request.signal
        )
      } finally {
        resume()
      }
    }
    return serveAudioFile(filePath, request.headers, rendererOrigin)
  })

  ipcMain.handle('folder:pick-and-open', async (event) => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] })
    if (result.canceled || result.filePaths.length === 0) return null
    return openFolder(result.filePaths[0], event.sender)
  })

  ipcMain.handle('folder:open', async (event, folder: string) => {
    return openFolder(folder, event.sender)
  })

  ipcMain.handle('folder:open-last', async (event) => {
    const [mostRecent] = listCatalogs(catalogStorage())
    return mostRecent ? openFolder(mostRecent.folder, event.sender) : null
  })

  ipcMain.handle('folder:recent', () => listCatalogs(catalogStorage()))
  async function closeActiveLibrary(): Promise<void> {
    await closeWaveformPreparation()
    libraryUpdate = undefined
    await similarityLab?.lab.close(); similarityLab = undefined
    await closeDuplicateFinder()
    const previous = currentCatalog
    currentCatalog = null
    currentDb = null
    currentFolder = null
    try {
      await closeCatalogReaders()
    } finally {
      previous?.db.close()
    }
  }
  ipcMain.handle('folder:close', () =>
    withCatalogOperation(async () => {
      if (transferOperation)
        throw new Error('Wait for the current library operation to finish.')
      await closeActiveLibrary()
    })
  )
  ipcMain.handle('folder:remove-recent', (_event, folder: string) =>
    withCatalogOperation(async () => {
      if (!mainWindow || !listCatalogs(catalogStorage()).some((entry) => entry.folder === folder))
        throw new Error('Local library not found.')
      if (transferOperation)
        throw new Error('Wait for the current library operation to finish.')
      const choice = await confirmLibraryRemoval(mainWindow, folder)
      let error: string | undefined
      if (choice !== 'cancel') {
        const previous = currentCatalog?.source.folder === folder ? currentCatalog : undefined
        try {
          if (previous) await closeActiveLibrary()
          else if (choice === 'delete') await closeCatalogReaders()
          if (choice === 'delete') await deleteCatalog(catalogStorage(), folder, similarityStorage())
          else hideCatalog(catalogStorage(), folder)
        } catch (failure) {
          console.error('Could not remove local library', failure)
          error = 'The local catalog could not be fully removed. Audio files were not changed.'
          if (previous && existsSync(previous.filename)) {
            try {
              currentCatalog = {
                ...previous,
                db: openDatabase(previous.source.folder, previous.filename)
              }
              currentDb = currentCatalog.db
              currentFolder = currentCatalog.source.folder
            } catch (restoreError) {
              console.error('Could not reopen local library', restoreError)
            }
          }
        }
      }
      return {
        libraries: listCatalogs(catalogStorage()),
        current: await currentCatalogView(),
        error
      }
    })
  )
  ipcMain.handle('folder:current', currentCatalogView)
  ipcMain.handle('folder:online', async (_event, folder: string) => {
    const catalog = currentCatalog
    if (!catalog || catalog.source.folder !== folder) return false
    return catalogOnline(catalog.source)
  })
  ipcMain.handle('folder:reconnect', async (event, expectedFolder: string) => {
    if (!mainWindow) return null
    if (!currentCatalog || currentCatalog.source.folder !== expectedFolder)
      throw new Error('The active library changed. Select the saved library again.')
    const window = mainWindow
    return withCatalogOperation(async () => {
      const catalog = currentCatalog!
      const result = await dialog.showOpenDialog(window, {
        title: 'Locate the media folder for this catalog',
        properties: ['openDirectory']
      })
      if (result.canceled || !result.filePaths.length) return null
      const [destination] = result.filePaths
      const confirmation = await dialog.showMessageBox(window, {
        type: 'warning',
        buttons: ['Cancel', 'Reconnect'],
        defaultId: 0,
        cancelId: 0,
        message: 'Reconnect this catalog to the selected folder?',
        detail: `Choose the original library root. A changed folder or disk will restart indexing and mark entries unavailable until matched by relative path.\n\n${catalog.source.folder}\n→ ${destination}`
      })
      if (confirmation.response !== 1) return null
      await closeWaveformPreparation()
      await similarityLab?.lab.close()
      similarityLab = undefined
      await duplicateFinder?.recover()
      await closeDuplicateFinder()
      libraryUpdate = undefined
      const action = await reconnectCatalog(catalogStorage(), catalog, destination)
      currentFolder = catalog.source.folder
      if (action === 'recognized') return catalogView(catalog)
      const scan = await scanCatalog(event.sender, catalog)
      return { ...(await catalogView(catalog)), scan }
    })
  })

  ipcMain.handle('folder:counts', async () => {
    const catalog = currentCatalog
    if (!catalog) return null
    const counts = await readCatalog<CatalogCounts>(catalog.filename, { kind: 'totals' })
    if (catalog !== currentCatalog) throw new Error('The local library changed.')
    return { folder: catalog.source.folder, counts }
  })
  ipcMain.handle('library-update:settings', async (): Promise<LibraryUpdateSettings> => {
    const catalog = currentCatalog
    const offlineReason = catalog ? await libraryOfflineReason(catalog.source) : null
    if (catalog !== currentCatalog) throw new Error('The local library changed.')
    return { library: catalog?.source.folder ?? null, online: !!catalog && !offlineReason, offlineReason, status: catalog ? currentLibraryUpdate().status() : null }
  })
  ipcMain.handle('library-update:stop', () => libraryUpdate?.stop())

  ipcMain.handle('sounds:reindex', async (event) =>
    withCatalogOperation(async () => {
      if (!currentCatalog) throw new Error('No catalog open')
      return scanCatalog(event.sender, currentCatalog)
    })
  )

  ipcMain.handle('sounds:search', (_e, params: SearchParams) => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'page', params }) : []
  })

  async function similaritySettings(sender: WebContents): Promise<SimilaritySettings> {
    const library = currentCatalog?.source.folder ?? null
    try {
      const status = currentCatalog ? await currentSimilarity(sender).status() : null
      return { library, status }
    } catch (error) { return { library, status: null, error: error instanceof Error ? error.message : String(error) } }
  }
  ipcMain.handle('similarity:settings', event => similaritySettings(event.sender))
  ipcMain.handle('duplicates:settings', async (): Promise<DuplicateSettings> => {
    const catalog = currentCatalog
    if (!catalog) return { library: null, online: false, status: null }
    const online = await catalogOnline(catalog.source)
    if (catalog !== currentCatalog) throw new Error('The local library changed.')
    return { library: catalog.source.folder, online, status: currentDuplicateFinder().status() }
  })
  ipcMain.handle('duplicates:scan', () => currentDuplicateFinder().start())
  ipcMain.handle('duplicates:stop', () => duplicateFinder?.stop())
  ipcMain.handle('duplicates:cancel-trash', () => duplicateFinder?.cancelTrash())
  ipcMain.handle('duplicates:groups', (_event, offset: number, limit: number) => currentDuplicateFinder().groups(offset, limit))
  ipcMain.handle('duplicates:defaults', (_event, refreshDates: boolean = false) => currentDuplicateFinder().defaults(refreshDates))
  ipcMain.handle('duplicates:members', (_event, key: string, offset: number, limit: number) => currentDuplicateFinder().members(key, offset, limit))
  ipcMain.handle('duplicates:trash', async (event, input: DuplicateTrashRequest) => {
    if (process.platform !== 'darwin') throw new Error('Moving duplicates to Trash is available on macOS only.')
    const finder = currentDuplicateFinder()
    return withCatalogOperation(async () => {
      await similarityLab?.lab.close(); similarityLab = undefined
      await closeCatalogReaders()
      const resumePeaks = suspendWaveformWork(), resumeSpectral = suspendSpectralWork()
      try {
        return await finder.trash(input, async (plan, signal) => {
          if (!mainWindow || mainWindow.isDestroyed() || event.sender.isDestroyed() || isQuitting()) return false
          const response = await dialog.showMessageBox(mainWindow, { type: 'warning',
            signal,
            buttons: ['Cancel', 'Send to Trash'], defaultId: 0, cancelId: 0,
            message: `Send ${plan.sounds} duplicate sound(s), comprising ${plan.files} physical file(s), to macOS Trash?`,
            detail: `These are the actual soundbank files. At least one complete identical copy per group will be retained. No permanent-delete fallback is used.\n\nSelected:\n${plan.paths.slice(0, 30).join('\n')}${plan.paths.length > 30 ? '\n…' : ''}\n\nRetained:\n${plan.keepers.slice(0, 10).join('\n')}` })
          return response.response === 1 && !isQuitting() && !event.sender.isDestroyed()
        })
      } finally {
        resumePeaks(); resumeSpectral()
        waveformPreparation = undefined
        const target = mainWindow?.webContents
        if (target && !target.isDestroyed()) target.send('sounds:reindex-end')
      }
    })
  })

  ipcMain.handle('similarity:status', event => currentSimilarity(event.sender).status())
  ipcMain.handle('similarity:prepare', event => currentSimilarity(event.sender).prepare())
  ipcMain.handle('similarity:prepare-text', event => currentSimilarity(event.sender).prepare('text'))
  ipcMain.handle('similarity:scan', event => currentSimilarity(event.sender).scan())
  ipcMain.handle('similarity:search', (event, id: number) => currentSimilarity(event.sender).search(id))
  ipcMain.handle('similarity:search-region', (event, request: unknown) => currentSimilarity(event.sender).searchRegion(request))
  ipcMain.handle('similarity:search-text', (event, query: unknown) => currentSimilarity(event.sender).searchText(query))
  ipcMain.handle('similarity:page', (_event, request: unknown) => {
    if (!currentCatalog || !similarityLab || similarityLab.catalog !== currentCatalog || catalogBusy || metadataWriting)
      throw new Error('The local library changed or is being updated. Run the CLAP search again when ready.')
    return similarityLab.lab.page(request)
  })
  ipcMain.handle('similarity:reference-status', async (event, id: number): Promise<SimilarityReferenceStatus> => {
    try {
      if (!currentCatalog) return { available: false, message: 'Select a clip in an open Local library to find similar sounds.' }
      return await currentSimilarity(event.sender).referenceStatus(id)
    } catch { return { available: false, message: 'Analysis could not be checked. Wait for the current library operation and reselect the clip.' } }
  })
  ipcMain.handle('similarity:cancel-search', () => { similarityLab?.lab.cancelSearch() })
  ipcMain.handle('similarity:stop', () => { similarityLab?.lab.stop() })

  ipcMain.handle('sounds:selection-page', (_event, params: SearchParams, afterId: number) => {
    return currentCatalog
      ? readCatalog(currentCatalog.filename, { kind: 'selection', params, afterId })
      : []
  })

  ipcMain.handle('sounds:count', (_e, params: SearchParams) => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'count', params }) : 0
  })

  ipcMain.handle('sounds:set-sync-point', async (_event, input: { folder: string; id: number; path: string; seconds: number | null }): Promise<SourceSyncPoint | null> => {
    const catalog = currentCatalog
    if (!input || !catalog || catalog.source.folder !== input.folder || catalogBusy || metadataWriting || spotting)
      throw new Error('Open a Local library and wait for the current library operation.')
    if (typeof input.path !== 'string' || !Number.isSafeInteger(input.id) || (input.seconds !== null && typeof input.seconds !== 'number'))
      throw new Error('Invalid Sync Point request.')
    await requireCatalogMedia(input.path)
    if (catalog !== currentCatalog || catalogBusy || metadataWriting || spotting) throw new Error('The selected library changed.')
    return saveSyncPoint(catalog.db, input.id, input.path, input.seconds)
  })

  ipcMain.handle('sounds:clear-sync-points', (_event, input: { folder: string; selection: { id: number; path: string }[] }): void => {
    const catalog = currentCatalog
    if (!input || !catalog || input.folder !== catalog.source.folder || catalogBusy || metadataWriting || spotting)
      throw new Error('Open a Local library and wait for the current library operation.')
    clearSyncPoints(catalog.db, input.selection)
  })

  ipcMain.handle('sounds:get-by-path', (_event, folder: string, path: string) => {
    if (!currentCatalog || folder !== currentCatalog.source.folder || typeof path !== 'string' || !path || path.length > 4096)
      throw new Error('The selected library changed. Open the original library to recall this sound.')
    return getSoundByPath(currentCatalog.db, path)
  })

  ipcMain.handle('metadata:read', (_event, path: string) =>
    withCatalogOperation(async () => {
      if (!currentCatalog) throw new Error('Open a local library first.')
      if (spotting) throw new Error('Wait for the Pro Tools transfer to finish.')
      await requireCatalogMedia(path)
      metadataWriting = true
      try { return await readEditableMetadata(currentCatalog, metadataRecoveryStorage(), path) }
      finally { metadataWriting = false }
    })
  )
  ipcMain.handle('metadata:save', (_event, request: MetadataSaveRequest) =>
    withCatalogOperation(async () => {
      if (!currentCatalog) throw new Error('Open a local library first.')
      if (spotting) throw new Error('Wait for the Pro Tools transfer to finish.')
      metadataWriting = true
      try { return await saveEditableMetadata(currentCatalog, metadataRecoveryStorage(), request) }
      finally { metadataWriting = false }
    })
  )

  const batches = new Map<string, { owner: WebContents; ready: Promise<MetadataBatch>; batch?: MetadataBatch;
    cancelled: boolean; closing?: Promise<BatchMetadataStatus | null>; destroyed: () => void }>()
  async function closeBatch(owner: WebContents, id: string): Promise<BatchMetadataStatus | null> {
    const entry = batches.get(id)
    if (!entry) return null
    if (entry.owner !== owner) throw new Error('This metadata batch belongs to another window.')
    if (entry.closing) return entry.closing
    entry.cancelled = true; entry.batch?.cancel()
    entry.closing = (async () => {
      try { return await (await entry.ready).close() }
      finally { batches.delete(id); owner.removeListener('destroyed', entry.destroyed) }
    })()
    return entry.closing
  }
  function batchFor(owner: WebContents, id: string): MetadataBatch {
    const entry = batches.get(id)
    if (!entry || entry.owner !== owner || !entry.batch || entry.cancelled)
      throw new Error('This metadata batch is no longer available.')
    return entry.batch
  }
  async function withMetadataBatch<T>(work: (catalog: OpenCatalog) => Promise<T>): Promise<T> {
    return withCatalogOperation(async () => {
      if (!currentCatalog) throw new Error('Open a local library first.')
      if (spotting) throw new Error('Wait for the Pro Tools transfer to finish.')
      metadataWriting = true
      try { return await work(currentCatalog) } finally { metadataWriting = false }
    })
  }
  ipcMain.handle('metadata-batch:create', (event, id: string, selection: BatchMetadataSelection) =>
    withMetadataBatch(async catalog => {
      if (!selection || !Array.isArray(selection.ids)) throw new Error('Choose a library selection.')
      if (batches.size) throw new Error('Close the current batch editor first.')
      const report = (status: BatchMetadataStatus): void => {
        if (!event.sender.isDestroyed()) event.sender.send('metadata-batch:progress', status)
      }
      const entry = { owner: event.sender,
        ready: MetadataBatch.create(id, catalog, join(app.getPath('userData'), 'metadata-batches'), metadataRecoveryStorage(), report),
        cancelled: false, batch: undefined as MetadataBatch | undefined,
        destroyed: (): void => { void closeBatch(event.sender, id).catch(console.error) } }
      batches.set(id, entry)
      event.sender.once('destroyed', entry.destroyed)
      try {
        const batch = entry.batch = await entry.ready
        if (entry.cancelled || event.sender.isDestroyed()) return { ...batch.status(), phase: 'stopped', message: 'Cancelled.' }
        return await batch.prepare(catalog, selection.ids, selection.sortBy, selection.sortDir, selection.shuffleSeed, selection.preserveSelectionOrder)
      } catch (error) { await closeBatch(event.sender, id).catch(console.error); throw error }
    })
  )
  ipcMain.handle('metadata-batch:preview', (event, id: string, operations: unknown) =>
    withMetadataBatch(catalog => batchFor(event.sender, id).preview(catalog, operations)))
  ipcMain.handle('metadata-batch:page', (event, id: string, offset: number, filter: 'all' | 'changed' | 'errors') =>
    batchFor(event.sender, id).page(offset, filter))
  ipcMain.handle('metadata-batch:save', (event, id: string) =>
    withMetadataBatch(catalog => batchFor(event.sender, id).save(catalog, (oldPath, row) => {
      if (spottedPaths.delete(oldPath)) spottedPaths.add(row.path)
      if (listenedPaths.delete(oldPath)) listenedPaths.add(row.path)
    })))
  ipcMain.handle('metadata-batch:stop', (event, id: string) => batchFor(event.sender, id).cancel())
  ipcMain.handle('metadata-batch:close', (event, id: string) => closeBatch(event.sender, id))

  ipcMain.handle('waveform:peaks', async (_e, path: string, resolution?: WaveformResolution) => {
    await requireCatalogMedia(path)
    return getWaveformPeaks(path, resolution)
  })

  ipcMain.handle('waveform:preparation-settings', async (): Promise<WaveformPreparationSettings> => {
    const catalog = currentCatalog
    const online = !!catalog && await catalogOnline(catalog.source)
    if (catalog !== currentCatalog) throw new Error('The local library changed.')
    const status = catalog ? currentWaveformPreparation().status() : null
    return { library: catalog?.source.folder ?? null, online, status }
  })
  ipcMain.handle('waveform:stop-preparation', () => waveformPreparation?.stop())
  ipcMain.handle('waveform:prepare-catalog', () => {
    if (catalogBusy || metadataWriting) throw new Error('Wait for the current library operation to finish.')
    return currentWaveformPreparation().start()
  })

  ipcMain.handle('sounds:category-facets', () => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'facets' }) : []
  })

  ipcMain.handle('web-sounds:search', async (event, source: WebSoundSource, query, includeBy, page) => {
    const owner = event.sender.id
    let searches = webSearches.get(owner)
    if (!searches) { searches = new Map(); webSearches.set(owner, searches) }
    searches.get(source)?.abort()
    const controller = new AbortController(); searches.set(source, controller)
    try { return await searchWebSounds(source, query, includeBy, page, controller.signal) }
    finally {
      if (searches.get(source) === controller) searches.delete(source)
      if (!searches.size && webSearches.get(owner) === searches) webSearches.delete(owner)
    }
  })
  ipcMain.handle('web-sounds:sources', () => availableWebSources())
  ipcMain.handle('api-keys:freesound-status', event => freesoundStatus(event.sender.id))
  ipcMain.handle('api-keys:freesound-validate', (_event, id: unknown, key: unknown) => validateFreesoundKey(id, key))
  ipcMain.handle('api-keys:freesound-remove', () => removeFreesoundCredentials())
  ipcMain.handle('api-keys:freesound-disconnect', () => disconnectFreesound())
  ipcMain.handle('api-keys:freesound-connect', event => beginFreesoundLogin(event.sender.id))
  ipcMain.handle('api-keys:freesound-finish', (event, url: unknown) => finishFreesoundLogin(event.sender.id, url))
  ipcMain.handle('api-keys:freesound-cancel', event => cancelFreesoundLogin(event.sender.id))
  ipcMain.handle('api-keys:freesound-page', () => shell.openExternal(FREESOUND_KEYS_URL))
  ipcMain.handle('web-sounds:cancel-search', event => stopWebSearches(event.sender.id))
  ipcMain.handle('web-sounds:prepare', (event, id: string, requestId: string) => {
    if (spotting) throw new Error('Wait for the Pro Tools transfer to finish.')
    return prepareWebSound(event.sender.id, id, requestId, progress => {
      if (!event.sender.isDestroyed()) event.sender.send('web-sounds:download-progress', progress)
    })
  })
  ipcMain.handle('web-sounds:cancel-prepare', (event, requestId: string) => cancelWebPreparation(event.sender.id, requestId))
  ipcMain.handle('web-sounds:release', event => releaseWebSelection(event.sender.id))
  ipcMain.handle('web-sounds:open', (_event, url: unknown) => {
    if (!isWebSoundPage(url)) throw new Error('Invalid sound page.')
    return shell.openExternal(url)
  })

  ipcMain.on('shell:reveal', (_e, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  function popularityRecorder(filename: string, id: number, folder?: string): (result?: ProToolsPlacement) => void {
    try {
      const finish = beginSpotPopularity(filename, id)
      return (result) => {
        try {
          const update = finish(result)
          if (update && (folder === INTERNET_LIBRARY || currentCatalog?.filename === filename)) {
            mainWindow?.webContents.send('sounds:popularity-changed', {
              folder: folder ?? currentCatalog!.source.folder,
              ...update
            })
          }
        } catch (error) {
          console.warn('Spot succeeded but Popularity could not be saved:', error)
        }
      }
    } catch (error) {
      console.warn('Popularity tracking is unavailable:', error)
      return () => {}
    }
  }
  function markSpotted(path: string): void {
    spottedPaths.add(path)
    try {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('sounds:spotted', path)
    } catch (error) { console.warn('Could not refresh session Spot highlighting:', error) }
  }
  let transferOperation:
    { operation: ProToolsOperation; owner: number; resumeWaveforms: () => void } | undefined
  function beginTransferOperation(
    event: IpcMainInvokeEvent,
    id: string = randomUUID()
  ): ProToolsOperation {
    if (isQuitting()) throw new Error('The application is shutting down.')
    if (transferOperation) throw new Error('A Pro Tools operation is already running.')
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
      throw new Error('Invalid Pro Tools operation ID.')
    const operation = new ProToolsOperation(id, (progress) => {
      try {
        if (!event.sender.isDestroyed()) event.sender.send('protools:progress', progress)
      } catch {
        /* A closing renderer must not interrupt transfer verification or cleanup. */
      }
    })
    transferOperation = {
      operation,
      owner: event.sender.id,
      resumeWaveforms: suspendVisualWork()
    }
    operation.report({ phase: 'target', message: 'Reading the Pro Tools session and target…' })
    return operation
  }
  function finishTransferOperation(operation: ProToolsOperation): void {
    if (transferOperation?.operation === operation) {
      transferOperation.resumeWaveforms()
      transferOperation = undefined
    }
  }
  ipcMain.handle('protools:cancel', (event, id: string) =>
    transferOperation?.owner === event.sender.id && transferOperation.operation.id === id
      ? transferOperation.operation.cancel()
      : false
  )

  const runSpotHelper = promisify(execFile)
  const spotHelper =
    process.env.SLIP_SOUND_SPOT_HELPER ??
    (app.isPackaged
      ? join(process.resourcesPath, 'pro-tools-spot.cjs')
      : join(app.getAppPath(), 'ptsl-local', 'spot.cjs'))
  const helperAvailable = (): boolean =>
    process.platform === 'darwin' &&
    Boolean(spotHelper && isAbsolute(spotHelper) && existsSync(spotHelper))
  const targetTickets = new Map<number, { target: ProToolsTarget; capturedAt: number; elapsedMs: number }>()

  async function callSpotHelper(
    args: string[],
    timeout = 90_000,
    work?: ProToolsWork
  ): Promise<
    ProToolsPlacement & { target?: ProToolsTarget; sessionPath?: string; directSpot?: boolean }
  > {
    if (!spotHelper || !helperAvailable())
      throw new Error(`Launch ${APP_NAME} with the local Pro Tools helper.`)
    proToolsBridge ??= new ProToolsBridge(process.execPath, spotHelper)
    return proToolsBridge.call(args, timeout, work)
  }

  async function readSpotTarget(): Promise<ProToolsTarget> {
    const { target, error } = await callSpotHelper(['--session'])
    if (
      !target ||
      !SESSION_SAMPLE_RATES.some((rate) => rate === target.sampleRate) ||
      !SESSION_BIT_DEPTHS.includes(target.bitDepth)
    ) {
      throw new Error(error || 'Pro Tools is using an unsupported session format.')
    }
    proToolsFillFrames(target)
    return target
  }

  async function readSessionPath(): Promise<string | undefined> {
    if (!helperAvailable()) return
    const result = await callSpotHelper(['--session-path'], 4_000).catch(() => undefined)
    const openPath = result?.sessionPath
    if (typeof openPath !== 'string' || !isAbsolute(openPath)) return
    return openPath
  }

  function placeTransfer(
    transfer: ProToolsTransfer,
    targetToken: string,
    work?: ProToolsWork,
    cursor?: ProToolsSequenceCursor
  ): Promise<ProToolsPlacement> {
    const [file] = transfer.files
    const args = [
      String(transfer.profile.sampleRate),
      String(transfer.profile.bitDepth),
      String(file.channels),
      String(file.channelMask),
      targetToken,
      String(transfer.outputFrames),
      String(transfer.clipRegion?.startFrame ?? 0),
      String(transfer.clipRegion?.endFrame ?? transfer.outputFrames),
      JSON.stringify(transfer.files.map((file) => ({ bytes: file.bytes, sha256: file.sha256 })))
    ]
    if (cursor || transfer.syncOffsetFrames !== undefined) args.push(cursor ? JSON.stringify(cursor) : 'null')
    if (transfer.syncOffsetFrames !== undefined) args.push(String(transfer.syncOffsetFrames))
    // Allow complete fingerprint reads on slow session disks without timing out a valid placement prematurely.
    const verificationTime =
      Math.ceil(transfer.files.reduce((sum, media) => sum + media.bytes, 0) / (8 * 1024 * 1024)) *
      3000
    const timeout = Math.min(
      2_147_483_647,
      90_000 + Math.max(0, transfer.files.length - 1) * 75_000 + verificationTime
    )
    return transfer.files.length > 1
      ? callSpotHelper(
          ['--stack', JSON.stringify(transfer.files.map((file) => file.path)), ...args],
          timeout,
          work
        )
      : callSpotHelper([file.path, ...args], timeout, work)
  }

  ipcMain.handle('sounds:spotted-paths', () => Array.from(spottedPaths))
  ipcMain.handle('sounds:listened-paths', () => Array.from(listenedPaths))
  ipcMain.on('sounds:listened', (_event, path: unknown) => {
    if (typeof path === 'string' && path.length > 0 && path.length <= 4096) listenedPaths.add(path)
  })
  ipcMain.handle('protools:spot-target', async event => {
    const started = performance.now()
    const target = await readSpotTarget()
    targetTickets.set(event.sender.id, { target, capturedAt: performance.now(), elapsedMs: performance.now() - started })
    return target
  })
  ipcMain.handle('protools:session-path', async () => (await readSessionPath()) ?? null)
  ipcMain.handle(
    'protools:quick-spot',
    async (event, input: QuickSpotRequest | QuickSpotSequenceRequest, token: string, operationId?: string) => {
      if (spotting) throw new Error('A Pro Tools transfer is already in progress.')
      if (metadataWriting) throw new Error('Wait for metadata saving to finish.')
      if (catalogBusy) throw new Error('Wait for the catalog operation to finish.')
      if (!input || typeof input !== 'object') throw new Error('Invalid Pro Tools transfer request.')
      const operation = beginTransferOperation(event, operationId)
      spotting = true
      const started = performance.now()
      let checkpoint = started
      let initialTargetMs = 0
      let outcome = 'failed'
      const timings: Record<string, number> = {}
      const measure = (phase: string): void => {
        const now = performance.now()
        timings[phase] = Math.round(now - checkpoint)
        checkpoint = now
      }
      let finishPopularity: ((result?: ProToolsPlacement) => void) | undefined
      let releaseInternetMedia: (() => void) | undefined
      try {
        // The renderer just requested this exact server-owned capture. Consume it
        // once instead of recapturing the same target in a second helper request.
        // Old/replayed tickets fall back to a fresh lookup. Placement still checks
        // the complete target again, including after native automation consent.
        const ticket = targetTickets.get(event.sender.id)
        targetTickets.delete(event.sender.id)
        const reuseTarget = ticket && ticket.target.token === token && performance.now() - ticket.capturedAt <= 1000
        initialTargetMs = ticket?.elapsedMs ?? 0
        const target = reuseTarget ? ticket.target : await readSpotTarget()
        measure('targetMs')
        timings.targetMs += Math.round(initialTargetMs)
        operation.signal.throwIfAborted()
        if (!target.name || !target.position || !target.channels || token !== target.token) {
          throw new Error('The Pro Tools target changed. Refresh the target before placing.')
        }
        const asciiFilenames = getProToolsAsciiFilenames()
        const requestFor = (sourcePath: string, region: ProToolsTransferRequest['region']): ProToolsTransferRequest => ({
          sourcePath,
          region,
          asciiFilenames,
          varispeed: input.varispeed,
          preservePitch: input.preservePitch,
          clipGainDb: input.clipGainDb,
          verb: input.verb,
          phat: input.phat,
          sumToMono: input.sumToMono,
          preserveHandles: input.preserveHandles === undefined ? true : input.preserveHandles,
          profile: {
            sampleRate: target.sampleRate,
            bitDepth: target.bitDepth,
            channels: target.channels === 1 ? 'split-mono' : 'interleaved'
          }
        })
        if ('selection' in input) {
          const catalog = currentCatalog
          if (!catalog || input.catalogFolder !== catalog.source.folder)
            throw new Error('The selected library changed. Select the sounds again.')
          if (!Array.isArray(input.selection) || input.selection.length < 2 || input.selection.length > 2000000 ||
              input.selection.some(sound => !sound || typeof sound.path !== 'string' || !sound.path || sound.path.length > 4096))
            throw new Error('Select at least two valid library sounds.')
          const paths = new Map(input.selection.map(sound => [sound.id, sound.path]))
          if (input.preserveSelectionOrder !== undefined && typeof input.preserveSelectionOrder !== 'boolean')
            throw new Error('Invalid selected-sound order.')
          // Freeze order before Popularity increments, including the current Shuffle rank.
          const sounds = Array.from(orderedSoundSelection(catalog.db, input.selection.map(sound => sound.id), input.sortBy, input.sortDir, input.shuffleSeed, input.preserveSelectionOrder))
          if (sounds.length < 2) throw new Error('Select at least two distinct library sounds.')
          for (const [index, sound] of sounds.entries()) {
            operation.signal.throwIfAborted()
            if (paths.get(sound.id) !== sound.path) throw new Error('The selected source files changed. Select the sounds again.')
            validateProToolsTransfer(requestFor(sound.path, null))
            if (sound.missing || !proToolsChannelsCompatible(sound.channels, target.channels, input.sumToMono))
              throw new Error(`${sound.filename}: source unavailable or incompatible with the selected Pro Tools track.`)
            operation.report({ phase: 'source', message: `Checking ${sounds.length} selected media files…`, completed: index, total: sounds.length })
            await requireCatalogMedia(sound.path)
            try { await access(sound.path, constants.R_OK) }
            catch { throw new Error(`${sound.filename}: the source audio is unavailable or unreadable.`) }
          }
          const destination = target.sessionPath ? await getSessionAudioFolder(target.sessionPath) : undefined
          if (!destination) throw new Error('Open and save a Pro Tools session before sending media.')
          const result = await spotSequence(sounds, target, operation, {
            prepare: async (sound, work) => {
              const request = requestFor(sound.path, null)
              request.expectedChannels = sound.channels ?? undefined
              request.padLfe = target.channels === 6 && !input.sumToMono
              const transfer = await prepareProToolsTransfer(request, destination, undefined, work)
              validateTransferTarget(transfer, target.channels!)
              return transfer
            },
            place: (transfer, cursor, work) => placeTransfer(transfer, token, work, cursor),
            confirmed: (sound, placement) => {
              const finish = popularityRecorder(catalog.filename, sound.id)
              finish(placement); finish()
              markSpotted(sound.path)
            }
          })
          outcome = result.cancelled ? 'cancelled' : result.completed === result.total ? 'confirmed' : result.completed ? 'partial' : 'failed'
          if (result.completed && !result.cancelled) await runSpotHelper('/usr/bin/open', ['-b', 'com.avid.ProTools'], { timeout: 5000 })
            .catch(error => console.warn('Could not bring Pro Tools to the foreground', error))
          return result
        }
        const request = requestFor(input.sourcePath, input.region)
        validateProToolsTransfer(request)
        const internet = input.webSoundId === undefined ? undefined : await webSpotSource(input.webSoundId, input.sourcePath)
        releaseInternetMedia = internet?.release
        const catalog = currentCatalog
        const sound = internet?.row ?? (catalog ? getSoundByPath(catalog.db, request.sourcePath) : null)
        if (!sound || (!internet && !catalog)) throw new Error('Choose a catalog sound or a prepared Internet result.')
        if (internet) { request.naming = internet.naming; request.origin = internet.origin }
        request.expectedChannels = sound.channels ?? undefined
        request.padLfe = target.channels === 6 && !input.sumToMono
        finishPopularity = popularityRecorder(internet?.filename ?? catalog!.filename, sound.id, internet?.folder)
        if (!internet) {
          await requireCatalogMedia(request.sourcePath)
          if (proToolsFillFrames(target) === undefined) request.syncPoint = await savedSyncPoint(catalog!.db, request.sourcePath)
        }
        measure('validationMs')
        // GetSessionPath was already part of the captured target. The handoff
        // validates that session again before any Pro Tools placement.
        const destination = target.sessionPath ? await getSessionAudioFolder(target.sessionPath) : undefined
        if (!destination) throw new Error('Open and save a Pro Tools session before sending media.')
        measure('destinationMs')
        const transfer = await prepareProToolsTransfer(request, destination, internet?.identity, operation)
        validateTransferTarget(transfer, target.channels)
        measure('preparationMs')
        operation.handoff()
        try {
          const result = await placeTransfer(transfer, token, operation).finally(() => measure('handoffMs'))
          outcome = isConfirmedPlacement(result) ? 'confirmed' : result.retryable ? 'rejected' : 'unknown'
          if (isConfirmedPlacement(result)) {
            markSpotted(sound.path)
          }
          finishPopularity(result)
          if (result.message && !result.error) {
            await runSpotHelper('/usr/bin/open', ['-b', 'com.avid.ProTools'], {
              timeout: 5000
            }).catch((error) => console.warn('Could not bring Pro Tools to the foreground', error))
          }
          measure('focusMs')
          return result
        } catch {
          outcome = 'unknown'
          return {
            error: 'Placement status unknown. Check the Pro Tools Clip List and timeline.',
            retryable: false
          }
        }
      } catch (error) {
        if (operation.isCancellation(error)) {
          outcome = 'cancelled'
          return { cancelled: true, retryable: true }
        }
        throw error
      } finally {
        finishPopularity?.()
        releaseInternetMedia?.()
        spotting = false
        finishTransferOperation(operation)
        // One small diagnostic file, overwritten after each Spot and never stored
        // with media identities. This I/O is outside the placement's critical path.
        void writeFile(join(app.getPath('userData'), 'last-spot-timing.json'), JSON.stringify({
          recordedAt: new Date().toISOString(), outcome, ...timings,
          totalMs: Math.round(performance.now() - started + initialTargetMs)
        }, null, 2)).catch(error => console.warn('Could not write Spot timings:', error))
      }
    }
  )

  ipcMain.handle('protools:get-ascii-filenames', () => getProToolsAsciiFilenames())
  ipcMain.handle('protools:set-ascii-filenames', (_event, enabled: boolean) => setProToolsAsciiFilenames(enabled))

  ipcMain.handle('mcp:get-status', () => getMcpStatus())

  ipcMain.handle('mcp:set-enabled', async (_e, enabled: boolean) => {
    setMcpEnabled(enabled)
    if (enabled) {
      await enableMcp()
    } else {
      await disableMcp()
    }
    return getMcpStatus()
  })

  try {
    trimPeaksCache()
  } catch {
    // cache trimming is best-effort
  }
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  // MCP server: exposes the library to external AI hosts (Claude Desktop,
  // Cursor, VS Code, ...) over local Streamable HTTP. Entirely optional to
  // the rest of the app — if it fails to bind (port taken, etc.) we just log
  // and move on, the desktop app itself works the same either way. Only
  // auto-starts if the user hasn't turned it off from Settings.
  // This build forces the preference off and rejects re-enabling it.
  if (getMcpEnabled()) {
    void enableMcp()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

const isQuitting = configureApplicationShutdown(async () => {
  // Begin every stop even if another cleanup fails. In particular, the process
  // must outlive SimilarityLab.close(), which drains ONNX before worker exit.
  const tasks: (() => unknown)[] = [
    () => libraryUpdate?.stop(),
    () => waveformPreparation?.stop(),
    () => similarityLab?.lab.close(),
    () => duplicateFinder?.close(),
    () => releaseFreesoundEvents?.(),
    () => { if (mainWindow && !mainWindow.isDestroyed()) cancelFreesoundLogin(mainWindow.webContents.id) },
    () => { for (const owner of webSearches.keys()) stopWebSearches(owner) },
    () => closeWebMedia(),
    () => proToolsBridge?.close(),
    () => closeCatalogReaders(),
    () => clearMcpConnectionInfo(),
    () => mcpHandle?.stop()
  ]
  const results = await Promise.allSettled(tasks.map(task => Promise.resolve().then(task)))
  const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length) throw new AggregateError(failures, 'Background shutdown did not complete.')
})
