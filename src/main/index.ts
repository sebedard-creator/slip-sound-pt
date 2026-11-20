import { isWebSoundPage, searchWebSounds } from './webSounds'
import { randomUUID } from 'node:crypto'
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
import { realpath } from 'fs/promises'
import { existsSync } from 'fs'
import { serveAudioFile } from './audioProtocol'
import { servePreviewAudio } from './previewAudio'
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
  openDatabase,
  SearchParams
} from './db'
import { reindexFolder } from './indexer'
import { beginSpotPopularity } from './popularity'
import { getSessionAudioFolder } from './proToolsSession'
import {
  prepareProToolsTransfer,
  validateProToolsTransfer,
  validateTransferTarget
} from './proToolsTransfer'
import { ProToolsOperation, type ProToolsWork } from './proToolsOperation'
import type { IpcMainInvokeEvent } from 'electron'
import {
  SESSION_BIT_DEPTHS,
  SESSION_SAMPLE_RATES,
  proToolsFillFrames,
  isConfirmedPlacement,
  type ProToolsPlacement,
  type ProToolsTarget,
  type ProToolsTransfer,
  type ProToolsTransferRequest,
  type QuickSpotRequest
} from '../shared/proTools'
import { getWaveformPeaks, prepareWaveform, trimPeaksCache, suspendWaveformWork } from './peaks'
import type { WaveformResolution } from '../shared/waveform'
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
import type { CatalogView, ScanResult } from '../shared/catalog'
import { getMcpEnabled, setMcpEnabled } from './prefs'
import { exportNamedAudio } from './export'
import { confirmLibraryRemoval } from './libraryConfirmation'
import { startMcpServer, McpServerHandle, McpDeps } from './mcp/server'
import { writeMcpConnectionInfo, clearMcpConnectionInfo } from './mcp/connectionInfo'

// One writer owns each local catalog and its scan lifecycle.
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
    return await reindexFolder(
      catalog.db,
      catalog.source.folder,
      (done, total) => send('sounds:reindex-progress', { done, total }),
      catalog.source.identity
    )
  } finally {
    send('sounds:reindex-end')
  }
}

async function openFolder(folder: string, sender: WebContents): Promise<CatalogView> {
  return withCatalogOperation(async () => {
    const catalog = await activateCatalog(catalogStorage(), folder)
    await closeCatalogReaders()
    waveformPreparation?.abort()
    currentDb?.close()
    currentCatalog = catalog
    currentDb = catalog.db
    currentFolder = catalog.source.folder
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
      backgroundThrottling: false,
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
    if (url.searchParams.has('preview')) {
      const resume = url.searchParams.get('priority') === '1' ? suspendWaveformWork() : () => {}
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
      if (transferOperation || waveformPreparation)
        throw new Error('Wait for the current library operation to finish.')
      await closeActiveLibrary()
    })
  )
  ipcMain.handle('folder:remove-recent', (_event, folder: string) =>
    withCatalogOperation(async () => {
      if (!mainWindow || !listCatalogs(catalogStorage()).some((entry) => entry.folder === folder))
        throw new Error('Local library not found.')
      if (transferOperation || waveformPreparation)
        throw new Error('Wait for the current library operation to finish.')
      const choice = await confirmLibraryRemoval(mainWindow, folder)
      let error: string | undefined
      if (choice !== 'cancel') {
        const previous = currentCatalog?.source.folder === folder ? currentCatalog : undefined
        try {
          if (previous) await closeActiveLibrary()
          else if (choice === 'delete') await closeCatalogReaders()
          if (choice === 'delete') await deleteCatalog(catalogStorage(), folder)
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
  ipcMain.handle('folder:reconnect', async (event) => {
    if (!mainWindow || !currentCatalog) return null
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
        detail: `Existing catalog entries will be matched by relative path. Choose the same media collection.\n\n${catalog.source.folder}\n→ ${destination}`
      })
      if (confirmation.response !== 1) return null
      waveformPreparation?.abort()
      await reconnectCatalog(catalogStorage(), catalog, destination)
      currentFolder = catalog.source.folder
      const scan = await scanCatalog(event.sender, catalog)
      return { ...(await catalogView(catalog)), scan }
    })
  })

  ipcMain.handle('sounds:reindex', async (event) =>
    withCatalogOperation(async () => {
      if (!currentCatalog) throw new Error('No catalog open')
      return scanCatalog(event.sender, currentCatalog)
    })
  )

  ipcMain.handle('sounds:search', (_e, params: SearchParams) => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'page', params }) : []
  })

  ipcMain.handle('sounds:selection-page', (_event, params: SearchParams, afterId: number) => {
    return currentCatalog
      ? readCatalog(currentCatalog.filename, { kind: 'selection', params, afterId })
      : []
  })

  ipcMain.handle('sounds:count', (_e, params: SearchParams) => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'count', params }) : 0
  })

  ipcMain.handle('waveform:peaks', async (_e, path: string, resolution?: WaveformResolution) => {
    await requireCatalogMedia(path)
    return getWaveformPeaks(path, resolution)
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
      if (!event.sender.isDestroyed())
        event.sender.send('waveform:preparation-progress', { done, total, failed })
    }
    try {
      if (!(await catalogOnline(catalog.source)))
        throw new Error('Connect the catalog drive first.')
      if (controller.signal.aborted) return { done, failed, stopped: true }
      const { total } = catalog.db
        .prepare('SELECT count(*) AS total FROM sounds s WHERE missing = 0 AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path = s.path)')
        .get() as { total: number }
      const page = catalog.db.prepare(
        'SELECT id, path FROM sounds s WHERE id > ? AND missing = 0 AND NOT EXISTS(SELECT 1 FROM sound_members sm WHERE sm.path = s.path) ORDER BY id LIMIT 128'
      )
      notify(total)
      while (!controller.signal.aborted) {
        if (!(await catalogOnline(catalog.source)))
          throw new Error('The catalog drive was disconnected.')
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
            await new Promise<void>((resolve) => setImmediate(resolve))
          }
        }
      }
      notify(total)
      return { done, failed, stopped: controller.signal.aborted }
    } finally {
      waveformPreparation = undefined
    }
  })

  ipcMain.handle('sounds:category-facets', () => {
    return currentCatalog ? readCatalog(currentCatalog.filename, { kind: 'facets' }) : []
  })

  ipcMain.handle('web-sounds:search', (_event, source, query, includeBy, page) =>
    searchWebSounds(source, query, includeBy, page)
  )
  ipcMain.handle('web-sounds:open', (_event, url: unknown) => {
    if (!isWebSoundPage(url)) throw new Error('Invalid sound page.')
    return shell.openExternal(url)
  })

  ipcMain.on('shell:reveal', (_e, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  function popularityRecorder(filename: string, id: number): (result?: ProToolsPlacement) => void {
    try {
      const finish = beginSpotPopularity(filename, id)
      return (result) => {
        try {
          const update = finish(result)
          if (update && currentCatalog?.filename === filename) {
            mainWindow?.webContents.send('sounds:popularity-changed', {
              folder: currentCatalog.source.folder,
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
  let transferOperation:
    { operation: ProToolsOperation; owner: number; resumeWaveforms: () => void } | undefined
  function beginTransferOperation(
    event: IpcMainInvokeEvent,
    id: string = randomUUID()
  ): ProToolsOperation {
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
      resumeWaveforms: suspendWaveformWork()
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
  let spotting = false
  const spotHelper =
    process.env.SLIP_SOUND_SPOT_HELPER ??
    (app.isPackaged
      ? join(process.resourcesPath, 'pro-tools-spot.cjs')
      : join(app.getAppPath(), 'ptsl-local', 'spot.cjs'))
  const helperAvailable = (): boolean =>
    process.platform === 'darwin' &&
    Boolean(spotHelper && isAbsolute(spotHelper) && existsSync(spotHelper))

  async function spotAvailable(): Promise<boolean> {
    if (!helperAvailable()) return false
    try {
      const capabilities = await callSpotHelper(['--capabilities'], 4_000)
      return capabilities.directSpot === true
    } catch {
      return false
    }
  }

  async function callSpotHelper(
    args: string[],
    timeout = 90_000,
    work?: ProToolsWork
  ): Promise<
    ProToolsPlacement & { target?: ProToolsTarget; sessionPath?: string; directSpot?: boolean }
  > {
    if (!spotHelper || !helperAvailable())
      throw new Error('Launch Slip Sound with the local Pro Tools helper.')
    const task = runSpotHelper(process.execPath, [spotHelper, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout,
      maxBuffer: 4 * 1024 * 1024
    })
    let pending = ''
    if (work)
      task.child.stderr?.on('data', (chunk: Buffer) => {
        pending = (pending + chunk.toString()).slice(-65536)
        for (;;) {
          const end = pending.indexOf('\n')
          if (end < 0) break
          const line = pending.slice(0, end)
          pending = pending.slice(end + 1)
          if (line.startsWith('SLIP_SOUND_PROGRESS ')) {
            try {
              const update = JSON.parse(line.slice(20))
              if (['verify', 'place'].includes(update.phase) && typeof update.message === 'string')
                work.report?.(update)
            } catch {
              /* Keep ordinary helper errors separate from progress messages. */
            }
          }
        }
      })
    const { stdout } = await task
    return JSON.parse(stdout)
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

  async function sessionAudioFiles(expectedSessionPath?: string): Promise<string | undefined> {
    if (!helperAvailable()) return
    const result = await callSpotHelper(['--session-path'], 4_000).catch(() => undefined)
    const openPath = result?.sessionPath
    if (typeof openPath !== 'string' || !isAbsolute(openPath)) return
    if (expectedSessionPath) {
      const [expected, actual] = await Promise.all(
        [expectedSessionPath, openPath].map((path) => realpath(path))
      )
      if (expected.normalize('NFC') !== actual.normalize('NFC'))
        throw new Error('The active Pro Tools session changed. Refresh before sending.')
    }
    return getSessionAudioFolder(openPath)
  }

  function placeTransfer(
    transfer: ProToolsTransfer,
    targetToken: string,
    work?: ProToolsWork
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

  ipcMain.handle('protools:spot-available', spotAvailable)
  ipcMain.handle('sounds:spotted-paths', () => Array.from(spottedPaths))
  ipcMain.handle('protools:spot-target', readSpotTarget)
  ipcMain.handle(
    'protools:quick-spot',
    async (event, input: QuickSpotRequest, token: string, operationId?: string) => {
      if (spotting) throw new Error('A Pro Tools transfer is already in progress.')
      const operation = beginTransferOperation(event, operationId)
      spotting = true
      let finishPopularity: ((result?: ProToolsPlacement) => void) | undefined
      try {
        const target = await readSpotTarget()
        operation.signal.throwIfAborted()
        if (!target.name || !target.position || !target.channels || token !== target.token) {
          throw new Error('The Pro Tools target changed. Refresh the target before placing.')
        }
        const request: ProToolsTransferRequest = {
          sourcePath: input.sourcePath,
          region: input.region,
          varispeed: input.varispeed,
          sumToMono: input.sumToMono,
          preserveHandles: true,
          profile: {
            sampleRate: target.sampleRate,
            bitDepth: target.bitDepth,
            channels: target.channels === 1 ? 'split-mono' : 'interleaved'
          }
        }
        validateProToolsTransfer(request)
        const catalog = currentCatalog
        const sound = catalog ? getSoundByPath(catalog.db, request.sourcePath) : null
        if (!catalog || !sound) throw new Error('Choose a file from the active catalog.')
        request.expectedChannels = sound.channels ?? undefined
        finishPopularity = popularityRecorder(catalog.filename, sound.id)
        await requireCatalogMedia(request.sourcePath)
        const destination = await sessionAudioFiles(target.sessionPath)
        if (!destination) throw new Error('Open and save a Pro Tools session before sending media.')
        const transfer = await prepareProToolsTransfer(request, destination, undefined, operation)
        validateTransferTarget(transfer, target.channels)
        operation.handoff()
        try {
          const result = await placeTransfer(transfer, token, operation)
          if (isConfirmedPlacement(result)) {
            spottedPaths.add(sound.path)
            try {
              if (mainWindow && !mainWindow.webContents.isDestroyed())
                mainWindow.webContents.send('sounds:spotted', sound.path)
            } catch (error) {
              console.warn('Could not refresh session Spot highlighting:', error)
            }
          }
          finishPopularity(result)
          if (result.message && !result.error) {
            await runSpotHelper('/usr/bin/open', ['-b', 'com.avid.ProTools'], {
              timeout: 5000
            }).catch((error) => console.warn('Could not bring Pro Tools to the foreground', error))
          }
          return result
        } catch {
          return {
            error: 'Placement status unknown. Check the Pro Tools Clip List and timeline.',
            retryable: false
          }
        }
      } catch (error) {
        if (operation.isCancellation(error)) return { cancelled: true, retryable: true }
        throw error
      } finally {
        finishPopularity?.()
        spotting = false
        finishTransferOperation(operation)
      }
    }
  )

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
  void closeCatalogReaders().catch((error) =>
    console.warn('Could not close library readers', error)
  )
  clearMcpConnectionInfo()
  void mcpHandle?.stop()
})
