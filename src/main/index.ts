import { isWebSoundPage, searchWebSounds } from './webSounds'
import { randomUUID } from 'node:crypto'
import { PROJECT_SAMPLE_RATES, type ProjectSettings, type SoundProject } from '../shared/projects'
import { app, shell, BrowserWindow, ipcMain, dialog, protocol, WebContents, nativeImage } from 'electron'
import { join, basename, dirname, extname, relative, sep, isAbsolute } from 'path'
import { mkdtemp, realpath, rm, stat, writeFile } from 'fs/promises'
import { createReadStream, existsSync, lstatSync } from 'fs'
import { Readable } from 'stream'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import type { DatabaseSync } from 'node:sqlite'
import icon from '../../resources/icon.png?asset'
import {
  searchSounds,
  countSounds,
  countMatchingSounds,
  getCategoryFacets,
  getSoundStates,
  restoreSoundStates,
  type SoundState,
  toggleFavorite,
  setFavorite,
  setCategory,
  setCategories,
  clearCategory,
  clearCategories,
  getSoundByPath,
  SearchParams
} from './db'
import { reindexFolder } from './indexer'
import { prepareProToolsTransfer, validateProToolsTransfer } from './proToolsTransfer'
import {
  SESSION_BIT_DEPTHS, SESSION_SAMPLE_RATES,
  type ProToolsPlacement, type ProToolsTarget, type ProToolsTransfer, type ProToolsTransferRequest, type QuickSpotRequest
} from '../shared/proTools'
import { getWaveformPeaks, prepareWaveform, trimPeaksCache } from './peaks'
import {
  activateCatalog, catalogOnline, catalogView, hideCatalog, listCatalogs, reconnectCatalog, type OpenCatalog
} from './catalogs'
import { closeCatalogReaders, readCatalog } from './catalogReaders'
import type { CatalogView, ScanResult } from '../shared/catalog'
import {
  getLastExportFolder,
  setLastExportFolder,
  getMcpEnabled,
  setMcpEnabled,
  getAutoCategorizationEnabled,
  setAutoCategorizationEnabled
} from './prefs'
import {
  exportRegion,
  generateExportFilename,
  getCapabilities,
  measureLoudness,
  sanitizeStem,
  ExportFormat,
  BitDepth,
  NamingMode
} from './export'
import {
  type RenderRequest,
  clearDragFolder,
  dragFolder,
  dragFolderInfo,
  renderProcessed,
  stageForDrag,
  trimRenderCache
} from './renders'
import { deletePreset, exportPresets, importPresets, listPresets, savePreset } from './presets'
import { getProjects, saveProjects, setDragBitDepth, setDragExportFolderPref } from './prefs'
import {
  type ProcessingEffects,
  type ProcessingSettings,
  decideGain,
  isIdentity,
  suffixFor,
  withoutFades
} from '../shared/processing'
import { startMcpServer, McpServerHandle, McpDeps } from './mcp/server'
import { writeMcpConnectionInfo, clearMcpConnectionInfo } from './mcp/connectionInfo'

// One writer owns each local catalog and its scan lifecycle.
if (!app.requestSingleInstanceLock()) app.quit()

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'sound-file',
    privileges: { standard: true, stream: true, bypassCSP: true, supportFetchAPI: true, corsEnabled: true }
  }
])



const AUDIO_MIME: Record<string, string> = {
  '.wav': 'audio/wav',
  '.bwf': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.m4a': 'audio/mp4'
}

// Serves a local audio file with proper HTTP Range support. The <audio>
// element issues `Range: bytes=N-` requests whenever it seeks (click-to-seek,
// region looping). Proxying to net.fetch(file://) ignores the Range header and
// returns the whole file from byte 0, so the media pipeline decodes header /
// misaligned PCM bytes as if they started at offset N — heard as a burst of
// extremely loud static.
async function serveAudioFile(filePath: string, rangeHeader: string | null): Promise<Response> {
  let size: number
  try {
    const st = await stat(filePath)
    if (!st.isFile()) return new Response(null, { status: 404 })
    size = st.size
  } catch {
    return new Response(null, { status: 404 })
  }

  const headers: Record<string, string> = {
    'Content-Type': AUDIO_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes'
  }

  const toBody = (start: number, end: number): ReadableStream =>
    Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream

  const match = rangeHeader ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim()) : null
  if (!match || (match[1] === '' && match[2] === '')) {
    headers['Content-Length'] = String(size)
    return new Response(size > 0 ? toBody(0, size - 1) : null, { status: 200, headers })
  }

  let start: number
  let end: number
  if (match[1] === '') {
    // Suffix range: last N bytes
    start = Math.max(0, size - parseInt(match[2], 10))
    end = size - 1
  } else {
    start = parseInt(match[1], 10)
    end = match[2] === '' ? size - 1 : Math.min(parseInt(match[2], 10), size - 1)
  }

  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  }

  headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  headers['Content-Length'] = String(end - start + 1)
  return new Response(toBody(start, end), { status: 206, headers })
}

let currentDb: DatabaseSync | null = null
let currentFolder: string | null = null
let mainWindow: BrowserWindow | null = null
let mcpHandle: McpServerHandle | null = null

let currentCatalog: OpenCatalog | null = null
let waveformPreparation: AbortController | undefined
let catalogBusy = false
const catalogStorage = (): string => join(app.getPath('userData'), 'catalogs')

async function withCatalogOperation<T>(work: () => Promise<T>): Promise<T> {
  if (catalogBusy) throw new Error('Wait for the current catalog operation to finish')
  catalogBusy = true
  try {
    return await work()
  } finally {
    catalogBusy = false
  }
}

async function scanCatalog(sender: WebContents, catalog: OpenCatalog): Promise<ScanResult> {
  const send = (channel: string, data?: unknown): void => {
    if (!sender.isDestroyed()) sender.send(channel, data)
  }
  send('sounds:reindex-start')
  try {
    return await reindexFolder(catalog.db, catalog.source.folder,
      (done, total) => send('sounds:reindex-progress', { done, total }),
      getAutoCategorizationEnabled(), catalog.source.identity)
  } finally {
    send('sounds:reindex-end')
  }
}

async function openFolder(folder: string, sender: WebContents): Promise<CatalogView> {
  return withCatalogOperation(async () => {
    const catalog = await activateCatalog(catalogStorage(), folder)
    waveformPreparation?.abort()
    currentDb?.close()
    currentCatalog = catalog
    currentDb = catalog.db
    currentFolder = catalog.source.folder
    const view = await catalogView(catalog)
    if (view.online && view.count === 0) {
      const scan = await scanCatalog(sender, catalog)
      return { ...await catalogView(catalog), scan }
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
  return !row?.missing && await catalogOnline(source)
}

async function requireCatalogMedia(path: string): Promise<void> {
  if (!(await catalogMediaAvailable(path))) throw new Error('This catalog media is unavailable')
}

const mcpDeps: McpDeps = {
  getLibrary: () => (currentFolder ? { folder: currentFolder, count: currentDb ? countSounds(currentDb) : 0 } : null),
  openLibrary: (folderPath) => {
    if (!mainWindow) throw new Error('No window available')
    return openFolder(folderPath, mainWindow.webContents)
  },
  getRecentLibraries: () => listCatalogs(catalogStorage()),
  search: (params) => (currentDb ? searchSounds(currentDb, params) : []),
  countMatching: (params) => (currentDb ? countMatchingSounds(currentDb, params) : 0),
  getSound: (path) => (currentDb ? getSoundByPath(currentDb, path) : null),
  getCategoryFacets: () => (currentDb ? getCategoryFacets(currentDb) : []),
  toggleFavorite: (path) => (currentDb ? toggleFavorite(currentDb, path) : false),
  setCategory: (path, category, subcategory) => {
    if (!currentDb) throw new Error('No library open')
    setCategory(currentDb, path, category, subcategory)
  },
  clearCategory: (path) => {
    if (!currentDb) throw new Error('No library open')
    clearCategory(currentDb, path)
  },
  revealInFolder: (path) => shell.showItemInFolder(path),
  exportSound: async (params) => {
    await requireCatalogMedia(params.sourcePath)
    await exportRegion(params)
    return params.destPath
  },
  reindex: () => withCatalogOperation(async () => {
    if (!currentCatalog || !mainWindow) throw new Error('No catalog open')
    return scanCatalog(mainWindow.webContents, currentCatalog)
  })
}

async function enableMcp(): Promise<void> {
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

function getMcpStatus(): { enabled: boolean; running: boolean; port: number | null; token: string | null; url: string | null } {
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
  mainWindow = new BrowserWindow({
    title: 'Slip Sound',
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.slipsound.app')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  protocol.handle('sound-file', async (request) => {
    let filePath = decodeURIComponent(new URL(request.url).pathname)
    if (process.platform === 'win32' && filePath.startsWith('/') && filePath[2] === ':') {
      filePath = filePath.slice(1)
    }
    if (!(await catalogMediaAvailable(filePath))) return new Response(null, { status: 404 })
    return serveAudioFile(filePath, request.headers.get('range'))
  })

  let activeProject: SoundProject | undefined

  ipcMain.handle('projects:list', () => getProjects())
  ipcMain.handle('projects:pick-folder', async (_event, destination: boolean) => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: destination ? 'Choose a project destination' : 'Choose a sound library',
      properties: destination ? ['openDirectory', 'createDirectory'] : ['openDirectory']
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  ipcMain.handle('projects:pick-session', async () => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose the Pro Tools session for this project',
      properties: ['openFile'],
      filters: [{ name: 'Pro Tools session', extensions: ['ptx'] }]
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  ipcMain.handle('projects:open', async (event, id?: string, settings?: ProjectSettings) => {
    const state = getProjects()
    const existing = state.projects.find(project => project.id === id)
    if (id && !existing) throw new Error('Project not found.')
    const project = settings ? { ...settings, name: settings.name.trim(), id: id ?? randomUUID() } : existing
    if (!project || !project.name || !isAbsolute(project.catalog) ||
        (project.destination && !isAbsolute(project.destination)) ||
        (project.sessionPath && !isAbsolute(project.sessionPath)) ||
        !PROJECT_SAMPLE_RATES.some(rate => rate === project.sampleRate) ||
        !SESSION_BIT_DEPTHS.includes(project.bitDepth) ||
        (project.format !== 'wav' && project.format !== 'ogg')) {
      throw new Error('Choose a project name, sound library and valid export settings.')
    }
    const catalog = currentFolder === project.catalog ? await currentCatalogView() : null
    const view = catalog ?? await openFolder(project.catalog, event.sender)
    const opened = { ...project, catalog: view.folder }
    saveProjects({ projects: [opened, ...state.projects.filter(item => item.id !== opened.id)], lastId: opened.id })
    activeProject = opened
    return { project: opened, catalog: view }
  })
  ipcMain.handle('projects:leave', () => { activeProject = undefined })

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
  ipcMain.handle('folder:remove-recent', (_e, folder: string) => {
    hideCatalog(catalogStorage(), folder)
    return listCatalogs(catalogStorage())
  })
  ipcMain.handle('folder:current', currentCatalogView)
  ipcMain.handle('folder:online', async (_event, folder: string) => {
    const catalog = currentCatalog
    if (!catalog || catalog.source.folder !== folder) return false
    return catalogOnline(catalog.source)
  })
  ipcMain.handle('folder:reconnect', async (event) => {
    if (!mainWindow || !currentCatalog) return null
    const window = mainWindow
    return withCatalogOperation(async () => {
      const catalog = currentCatalog!
      const result = await dialog.showOpenDialog(window, {
        title: 'Locate the media folder for this catalog', properties: ['openDirectory']
      })
      if (result.canceled || !result.filePaths.length) return null
      const [destination] = result.filePaths
      const confirmation = await dialog.showMessageBox(window, {
        type: 'warning', buttons: ['Cancel', 'Reconnect'], defaultId: 0, cancelId: 0,
        message: 'Reconnect this catalog to the selected folder?',
        detail: `Existing catalog entries will be matched by relative path. Choose the same media collection.\n\n${catalog.source.folder}\n→ ${destination}`
      })
      if (confirmation.response !== 1) return null
      const previousFolder = catalog.source.folder
      waveformPreparation?.abort()
      await reconnectCatalog(catalogStorage(), catalog, destination)
      currentFolder = catalog.source.folder
      const state = getProjects()
      if (state.projects.some(project => project.catalog === previousFolder)) {
        const projects = state.projects.map(project => project.catalog === previousFolder
          ? { ...project, catalog: catalog.source.folder } : project)
        saveProjects({ ...state, projects })
        activeProject = projects.find(project => project.id === activeProject?.id)
      }
      const scan = await scanCatalog(event.sender, catalog)
      return { ...await catalogView(catalog), scan }
    })
  })

  ipcMain.handle('sounds:reindex', async (event) => withCatalogOperation(async () => {
    if (!currentCatalog) throw new Error('No catalog open')
    return scanCatalog(event.sender, currentCatalog)
  }))

  ipcMain.handle('sounds:search', (_e, params: SearchParams) => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'page', params }) : []
  })

  ipcMain.handle('sounds:count', (_e, params: SearchParams) => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'count', params }) : 0
  })

  ipcMain.handle('sounds:states', (_e, paths: string[]) => {
    if (!currentDb) return []
    return getSoundStates(currentDb, paths)
  })

  ipcMain.handle('sounds:restore-states', (_e, states: SoundState[]) => {
    if (!currentDb) throw new Error('No library open')
    restoreSoundStates(currentDb, states)
  })

  ipcMain.handle('waveform:peaks', async (_e, path: string) => {
    await requireCatalogMedia(path)
    return getWaveformPeaks(path)
  })

  ipcMain.handle('waveform:stop-preparation', () => waveformPreparation?.abort())
  ipcMain.handle('waveform:prepare-catalog', async (event) => {
    const catalog = currentCatalog
    if (!catalog) throw new Error('Open a catalog first.')
    if (waveformPreparation) throw new Error('Waveform preparation is already running.')
    const controller = new AbortController()
    waveformPreparation = controller
    let done = 0
    let failed = 0
    let lastId = 0
    const notify = (total: number) => {
      if (!event.sender.isDestroyed()) event.sender.send('waveform:preparation-progress', { done, total, failed })
    }
    try {
      if (!(await catalogOnline(catalog.source))) throw new Error('Connect the catalog drive first.')
      if (controller.signal.aborted) return { done, failed, stopped: true }
      const { total } = catalog.db.prepare('SELECT count(*) AS total FROM sounds WHERE missing = 0').get() as { total: number }
      const page = catalog.db.prepare('SELECT id, path FROM sounds WHERE id > ? AND missing = 0 ORDER BY id LIMIT 128')
      notify(total)
      while (!controller.signal.aborted) {
        if (!(await catalogOnline(catalog.source))) throw new Error('The catalog drive was disconnected.')
        if (controller.signal.aborted) break
        const rows = page.all(lastId) as { id: number; path: string }[]
        if (!rows.length) break
        for (const row of rows) {
          if (controller.signal.aborted) break
          try {
            await prepareWaveform(row.path, controller.signal)
          } catch (error) {
            if (controller.signal.aborted) break
            const code = (error as NodeJS.ErrnoException).code
            if (code && code !== 'ENOENT') throw error
            failed++
          }
          if (controller.signal.aborted) break
          lastId = row.id
          done++
          if (done % 10 === 0) {
            notify(total)
            await new Promise<void>(resolve => setImmediate(resolve))
          }
        }
      }
      notify(total)
      return { done, failed, stopped: controller.signal.aborted }
    } finally {
      waveformPreparation = undefined
    }
  })

  ipcMain.handle('sounds:folder-tree', () => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'folders', root: currentCatalog.source.folder }) : null
  })

  ipcMain.handle('sounds:category-facets', () => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'facets' }) : []
  })

  ipcMain.handle('sounds:set-favorites', (_e, paths: string[], favorite: boolean) => {
    if (!currentDb) return
    for (const p of paths) setFavorite(currentDb, p, favorite)
  })

  ipcMain.handle('sounds:toggle-favorite', (_e, path: string) => {
    if (!currentDb) return false
    return toggleFavorite(currentDb, path)
  })

  ipcMain.handle('sounds:set-category', (_e, path: string, category: string, subcategory: string | null) => {
    if (!currentDb) return
    setCategory(currentDb, path, category, subcategory)
  })

  ipcMain.handle('sounds:set-categories', (_e, paths: string[], category: string, subcategory: string | null) => {
    if (!currentDb) return
    setCategories(currentDb, paths, category, subcategory)
  })

  ipcMain.handle('sounds:clear-category', (_e, path: string) => {
    if (!currentDb) return
    clearCategory(currentDb, path)
  })

  ipcMain.handle('sounds:clear-categories', (_e, paths: string[]) => {
    if (!currentDb) return
    clearCategories(currentDb, paths)
  })

  ipcMain.handle('web-sounds:search', (_event, source, query, includeBy, page) =>
    searchWebSounds(source, query, includeBy, page))
  ipcMain.handle('web-sounds:open', (_event, url: unknown) => {
    if (!isWebSoundPage(url)) throw new Error('Invalid sound page.')
    return shell.openExternal(url)
  })

  ipcMain.on('shell:reveal', (_e, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  interface ExportBatchFile {
    sourcePath: string
    start?: number
    end?: number
    // Output stem override (e.g. a named slice); used by "keep original" naming.
    name?: string
    // Seamless loop output: skip fades, they would break the loop join.
    excludeFades?: boolean
  }
  interface ExportBatchParams {
    files: ExportBatchFile[]
    format: ExportFormat
    sampleRate: number
    bitDepth?: BitDepth
    oggQuality?: number
    naming: NamingMode
    baseName: string
    processing?: ProcessingSettings
  }
  interface ExportBatchFileResult {
    sourcePath: string
    destPath?: string
    ok: boolean
    error?: string
  }

  const preparedTransfers = new Map<string, ProToolsTransfer>()
  let preparingTransfer = false

  ipcMain.handle('protools:prepare', async (_event, request: ProToolsTransferRequest) => {
    if (!mainWindow || preparingTransfer || spotting) throw new Error('A Pro Tools transfer is already being prepared')
    validateProToolsTransfer(request)
    const catalog = currentCatalog
    if (!catalog || !getSoundByPath(catalog.db, request.sourcePath)) {
      throw new Error('Choose a file from the active catalog')
    }
    preparingTransfer = true
    try {
      await requireCatalogMedia(request.sourcePath)
      const automaticFolder = await sessionAudioFiles()
      const destination = automaticFolder ?? (await dialog.showOpenDialog(mainWindow, {
        title: 'Choose a persistent folder for the Pro Tools transfer',
        properties: ['openDirectory', 'createDirectory'],
        ...(activeProject?.destination ? { defaultPath: activeProject.destination } : {})
      })).filePaths[0]
      if (!destination) return null
      if (catalog !== currentCatalog) throw new Error('The active catalog changed. Select the clip again.')
      await requireCatalogMedia(request.sourcePath)
      const transfer = await prepareProToolsTransfer(request, destination)
      preparedTransfers.set(transfer.id, transfer)
      if (preparedTransfers.size > 32) preparedTransfers.delete(preparedTransfers.keys().next().value!)
      return transfer
    } finally {
      preparingTransfer = false
    }
  })

  const runSpotHelper = promisify(execFile)
  const spotAttempts = new WeakSet<ProToolsTransfer>()
  let spotting = false
  const spotHelper = process.env.SLIP_SOUND_SPOT_HELPER ??
    (app.isPackaged ? join(process.resourcesPath, 'pro-tools-spot.cjs') : join(app.getAppPath(), 'ptsl-local', 'spot.cjs'))
  const helperAvailable = (): boolean =>
    process.platform === 'darwin' && Boolean(spotHelper && isAbsolute(spotHelper) && existsSync(spotHelper))

  async function spotAvailable(): Promise<boolean> {
    if (!helperAvailable()) return false
    try {
      const capabilities = await callSpotHelper(['--capabilities'], 4_000)
      return capabilities.directSpot === true
    } catch {
      return false
    }
  }

  async function callSpotHelper(args: string[], timeout = 90_000): Promise<ProToolsPlacement & { target?: ProToolsTarget; sessionPath?: string; directSpot?: boolean }> {
    if (!spotHelper || !helperAvailable()) throw new Error('Launch Slip Sound with the local Pro Tools helper.')
    const { stdout } = await runSpotHelper(process.execPath, [spotHelper, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout
    })
    return JSON.parse(stdout)
  }

  async function readSpotTarget(): Promise<ProToolsTarget> {
    const { target, error } = await callSpotHelper(['--session'])
    if (!target || !SESSION_SAMPLE_RATES.some(rate => rate === target.sampleRate) ||
        !SESSION_BIT_DEPTHS.includes(target.bitDepth)) {
      throw new Error(error || 'Pro Tools is using an unsupported session format.')
    }
    return target
  }

  async function requireProjectSession(openPath: string): Promise<void> {
    const linkedPath = activeProject?.sessionPath
    if (!linkedPath) return
    const paths = await Promise.all([linkedPath, openPath].map(async path =>
      (await realpath(path).catch(() => path)).normalize('NFC')
    ))
    if (paths[0] !== paths[1]) {
      throw new Error(`Open “${basename(linkedPath)}” in Pro Tools to send audio into this project.`)
    }
  }

  async function sessionAudioFiles(): Promise<string | undefined> {
    if (!helperAvailable()) return
    const result = await callSpotHelper(['--session-path'], 4_000).catch(() => undefined)
    const openPath = result?.sessionPath
    if (typeof openPath !== 'string' || !isAbsolute(openPath)) return
    await requireProjectSession(openPath)
    const folder = join(dirname(openPath), 'Audio Files')
    if (!(await stat(folder).catch(() => null))?.isDirectory()) {
      throw new Error(`The Audio Files folder is unavailable for “${basename(openPath)}”.`)
    }
    return folder
  }

  async function readProjectSpotTarget(): Promise<ProToolsTarget> {
    const target = await readSpotTarget()
    await requireProjectSession(target.sessionPath ?? '')
    return target
  }

  function placeTransfer(transfer: ProToolsTransfer, targetToken?: string): Promise<ProToolsPlacement> {
    const [file] = transfer.files
    return callSpotHelper([
      file.path, String(transfer.profile.sampleRate), String(transfer.profile.bitDepth),
      String(file.channels), String(file.channelMask), targetToken ?? '', String(transfer.outputFrames)
    ])
  }

  ipcMain.handle('protools:spot-available', spotAvailable)
  ipcMain.handle('protools:spot-target', readProjectSpotTarget)
  ipcMain.handle('protools:quick-spot', async (_event, input: QuickSpotRequest, token: string) => {
    if (spotting || preparingTransfer) throw new Error('A Pro Tools transfer is already in progress.')
    spotting = true
    let stage: string | undefined
    let removeStage = true
    try {
      const target = await readProjectSpotTarget()
      if (!target.name || !target.position || !target.channels || token !== target.token) {
        throw new Error('The Pro Tools target changed. Refresh the target before placing.')
      }
      const request: ProToolsTransferRequest = {
        sourcePath: input.sourcePath,
        region: input.region,
        profile: { sampleRate: target.sampleRate, bitDepth: target.bitDepth, channels: 'interleaved' }
      }
      validateProToolsTransfer(request)
      if (!currentCatalog || !getSoundByPath(currentCatalog.db, request.sourcePath)) {
        throw new Error('Choose a file from the active catalog.')
      }
      await requireCatalogMedia(request.sourcePath)
      let destination: string
      if (target.requiresPersistentSource) {
        const folder = await sessionAudioFiles()
        if (!folder) throw new Error('Open a saved Pro Tools session with an Audio Files folder.')
        destination = folder
      } else {
        stage = await mkdtemp(join(tmpdir(), 'slip-sound-spot-'))
        destination = stage
      }
      const processing = input.processing && input.excludeFades ? withoutFades(input.processing) : input.processing
      const transfer = await prepareProToolsTransfer(request, destination, processing)
      if (transfer.files[0].channels !== target.channels) {
        throw new Error('The WAV channel layout does not match the selected Pro Tools track.')
      }
      removeStage = false
      try {
        const result = await placeTransfer(transfer, token)
        removeStage = Boolean(result.message || result.retryable)
        if (result.message && !result.error) {
          await runSpotHelper('/usr/bin/open', ['-b', 'com.avid.ProTools'], { timeout: 5000 })
            .catch(error => console.warn('Could not bring Pro Tools to the foreground', error))
        }
        return result
      } catch {
        return { error: 'Placement status unknown. Check the Pro Tools Clip List and timeline.', retryable: false }
      }
    } finally {
      spotting = false
      if (stage && removeStage) await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(console.error)
    }
  })

  ipcMain.handle('protools:spot', async (_event, id: string) => {
    if (!(await spotAvailable())) throw new Error('Direct placement is unavailable. Prepare WAVs and import or drag them into Pro Tools.')
    const transfer = preparedTransfers.get(id)
    if (!transfer || transfer.files.length !== 1) throw new Error('Prepare a single interleaved WAV.')
    if (spotting || spotAttempts.has(transfer)) throw new Error('Check Pro Tools for the existing placement attempt.')
    const [file] = transfer.files
    const current = lstatSync(file.path)
    if (!current.isFile() || current.size !== file.bytes) throw new Error('Prepare the transfer again. The WAV changed.')
    spotting = true
    try {
      const target = await readProjectSpotTarget()
      spotAttempts.add(transfer)
      const result = await placeTransfer(transfer, target.token)
      if (result.retryable) spotAttempts.delete(transfer)
      return result
    } catch (error) {
      if (!spotAttempts.has(transfer)) throw error
      return { error: 'Placement status unknown. Check the Pro Tools Clip List and timeline.', retryable: false }
    } finally {
      spotting = false
    }
  })

  ipcMain.handle('protools:reveal', (_event, id: string) => {
    const transfer = preparedTransfers.get(id)
    if (!transfer) throw new Error('Prepare a Pro Tools transfer first')
    return shell.openPath(transfer.folder)
  })

  ipcMain.on('protools:drag', (event, id: string) => {
    const transfer = preparedTransfers.get(id)
    if (!transfer) {
      event.sender.send('protools:drag-error', 'Prepare a Pro Tools transfer first.')
      return
    }
    try {
      const files = transfer.files.map(file => {
        const current = lstatSync(file.path)
        if (!current.isFile() || current.size !== file.bytes) {
          throw new Error('Transfer files changed. Prepare the transfer again.')
        }
        return file.path
      })
      event.sender.startDrag({
        file: files[0], files, icon: nativeImage.createFromPath(icon).resize({ width: 32, height: 32 })
      })
    } catch (error) {
      event.sender.send('protools:drag-error', String(error))
    }
  })

  ipcMain.handle('sounds:export-batch', async (event, params: ExportBatchParams) => {
    if (!mainWindow) return { canceled: true, results: [] }
    const { files, format, sampleRate, bitDepth, oggQuality, naming, baseName, processing } = params

    const lastFolder = activeProject ? activeProject.destination : getLastExportFolder()
    const automaticFolder = format === 'wav' ? await sessionAudioFiles() : undefined
    const destFolder = automaticFolder ?? (await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Choose export destination folder',
      ...(lastFolder && existsSync(lastFolder) ? { defaultPath: lastFolder } : {})
    })).filePaths[0]
    if (!destFolder) return { canceled: true, results: [] }
    if (!automaticFolder && !activeProject) setLastExportFolder(destFolder)

    const results: ExportBatchFileResult[] = []
    const usedNames = new Set<string>()

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const originalStem = sanitizeStem(file.name) ?? basename(file.sourcePath, extname(file.sourcePath))
      const settings =
        processing && !isIdentity(processing) ? (file.excludeFades ? withoutFades(processing) : processing) : undefined
      const tag = settings ? suffixFor(settings) : ''
      let stem = generateExportFilename(originalStem, i, files.length, naming, baseName)
      if (tag) stem = `${stem}__${tag}`

      // Guard against filename collisions (e.g. two source files that share
      // a stem under "keep original", or a re-run into the same folder).
      let candidate = stem
      let suffix = 2
      while (usedNames.has(candidate) || existsSync(join(destFolder, `${candidate}.${format}`))) {
        candidate = `${stem}_${suffix}`
        suffix++
      }
      stem = candidate
      usedNames.add(stem)

      const destPath = join(destFolder, `${stem}.${format}`)
      try {
        await requireCatalogMedia(file.sourcePath)
        await exportRegion({
          sourcePath: file.sourcePath,
          destPath,
          format,
          sampleRate,
          bitDepth,
          oggQuality,
          start: file.start,
          end: file.end,
          processing: settings
        })
        results.push({ sourcePath: file.sourcePath, destPath, ok: true })
      } catch (err) {
        results.push({ sourcePath: file.sourcePath, ok: false, error: err instanceof Error ? err.message : String(err) })
      }

      event.sender.send('sounds:export-batch-progress', { done: i + 1, total: files.length })
    }

    return { canceled: false, destFolder, results }
  })

  // ---- Processing / drag-out renders (specs/processing.md) ----
  ipcMain.handle('process:capabilities', () => getCapabilities())

  ipcMain.handle('process:render', async (_e, req: RenderRequest) => {
    await requireCatalogMedia(req.sourcePath)
    return renderProcessed(req)
  })

  // Loudness readout for the Process panel: measured after the pre-gain chain.
  ipcMain.handle('process:measure', async (_e, req: RenderRequest) => {
    await requireCatalogMedia(req.sourcePath)
    const measurement = await measureLoudness({
      sourcePath: req.sourcePath,
      start: req.start,
      end: req.end,
      processing: req.processing
    })
    return { measurement, gain: req.processing ? decideGain(req.processing, measurement) : null }
  })

  // Copies cached renders into the persistent drag folder, then starts the OS drag.
  ipcMain.on('drag:start-rendered', (event, items: Array<{ path: string; name: string }>) => {
    if (!Array.isArray(items) || items.length === 0) return
    const files = stageForDrag(items)
    event.sender.startDrag({
      file: files[0],
      files,
      icon: nativeImage.createFromPath(icon).resize({ width: 32, height: 32 })
    })
  })

  ipcMain.handle('drag:info', () => dragFolderInfo())
  ipcMain.handle('drag:open-folder', () => shell.openPath(dragFolder().folder))
  ipcMain.handle('drag:choose-folder', async () => {
    if (!mainWindow) return dragFolderInfo()
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Choose drag export folder',
      defaultPath: dragFolder().folder
    })
    if (!res.canceled && res.filePaths[0]) setDragExportFolderPref(res.filePaths[0])
    return dragFolderInfo()
  })
  ipcMain.handle('drag:reset-folder', () => {
    setDragExportFolderPref(undefined)
    return dragFolderInfo()
  })
  ipcMain.handle('drag:set-bit-depth', (_e, bits: number) => {
    if (bits === 16 || bits === 24 || bits === 32) setDragBitDepth(bits)
    return dragFolderInfo()
  })
  ipcMain.handle('drag:clear', async () => {
    const removed = await clearDragFolder()
    return { removed, info: dragFolderInfo() }
  })

  ipcMain.handle('presets:list', () => listPresets())
  ipcMain.handle('presets:save', (_e, input: { id?: string; name: string; settings: ProcessingEffects }) => {
    savePreset(input)
    return listPresets()
  })
  ipcMain.handle('presets:delete', (_e, id: string) => {
    deletePreset(id)
    return listPresets()
  })
  ipcMain.handle('presets:export', async () => {
    if (!mainWindow) return null
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export processing presets',
      defaultPath: 'slip-sound-presets.json',
      filters: [{ name: 'Presets', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePath) return null
    return exportPresets(res.filePath)
  })
  ipcMain.handle('presets:import', async () => {
    if (!mainWindow) return null
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import processing presets',
      properties: ['openFile'],
      filters: [{ name: 'Presets', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const added = importPresets(res.filePaths[0])
    return { added, presets: listPresets() }
  })

  // Audio rendered in the renderer (e.g. a seamless loop) lands in a fresh temp
  // dir so it can go through the normal export pipeline like any source file.
  const MAX_TEMP_WAV_BYTES = 2 * 1024 * 1024 * 1024
  ipcMain.handle('sounds:write-temp-wav', async (_e, data: unknown, stem: unknown) => {
    if (!(data instanceof Uint8Array) || data.byteLength > MAX_TEMP_WAV_BYTES) {
      throw new Error('Invalid audio data')
    }
    const dir = await mkdtemp(join(tmpdir(), 'slip-sound-'))
    const name = sanitizeStem(typeof stem === 'string' ? stem : undefined) ?? 'audio'
    const destPath = join(dir, `${name}.wav`)
    await writeFile(destPath, data)
    return destPath
  })

  ipcMain.on('drag:start', (event, filePaths: string[]) => {
    if (filePaths.length === 0) return
    event.sender.startDrag({
      file: filePaths[0],
      files: filePaths,
      icon: nativeImage.createFromPath(icon).resize({ width: 32, height: 32 })
    })
  })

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

  ipcMain.handle('settings:get-auto-categorization', () => getAutoCategorizationEnabled())

  ipcMain.handle('settings:set-auto-categorization', (_e, enabled: boolean) => {
    setAutoCategorizationEnabled(enabled)
    return getAutoCategorizationEnabled()
  })

  try {
    trimRenderCache()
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
  if (getMcpEnabled()) {
    void enableMcp()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  closeCatalogReaders()
  clearMcpConnectionInfo()
  void mcpHandle?.stop()
})
