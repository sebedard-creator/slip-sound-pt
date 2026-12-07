import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase, insertSounds, getSoundByPath, type SoundRow } from './db'
import { readCatalogMedia, CATALOG_METADATA_VERSION } from './mediaMetadata'
import { previewInfo } from './previewAudio'
import { trustedWebSound, resolveWebMedia, type TrustedWebSound } from './webSounds'
import { AudioDownloadHttpError, openWebAudio } from './webDownload'
import { freesoundAccessToken, rejectFreesoundAccess } from './freesoundAuth'
import { readMediaIdentity } from '../../ptsl-local/media-identity.cjs'
import { mediaDescription } from '../shared/catalog'
import type { MediaNameFields } from '../shared/mediaNaming'
import { INTERNET_LIBRARY, type WebAudioAsset, type WebDownloadProgress, type WebMediaOrigin } from '../shared/webSounds'

const MAX_AUDIO_BYTES = 256 * 1024 * 1024
const CACHE_BYTES = 1024 * 1024 * 1024
const extensions = new Set(['.wav', '.bwf', '.flac', '.mp3', '.ogg', '.oga', '.opus', '.m4a', '.aif', '.aiff', '.aac'])
type Stored = { id: string; path: string; sha256: string; bytes: number; descriptor: string; checked: number; etag: string | null; modified: string | null; url: string }
let store: { root: string; filename: string; db: DatabaseSync } | undefined
let opening: { root: string; promise: Promise<NonNullable<typeof store>> } | undefined
const selected = new Map<number, string>()
const jobs = new Map<number, { id: string; controller: AbortController }>()
const leases = new Map<string, number>()

function database(): NonNullable<typeof store> {
  const root = join(app.getPath('userData'), 'cache', 'internet')
  if (store?.root === root) return store
  store?.db.close()
  const filename = join(root, 'internet.sqlite')
  // Called after asynchronous directory preparation, or after the first completed download.
  const db = openDatabase(root, filename)
  db.exec(`CREATE TABLE IF NOT EXISTS web_assets(id TEXT PRIMARY KEY, path TEXT, sha256 TEXT,
    bytes INTEGER, descriptor TEXT NOT NULL, checked INTEGER NOT NULL, etag TEXT, modified TEXT, url TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS web_asset_path ON web_assets(path);`)
  store = { root, filename, db }
  return store
}

async function directories(): Promise<NonNullable<typeof store>> {
  const root = join(app.getPath('userData'), 'cache', 'internet')
  if (store?.root === root) return store
  if (opening?.root === root) return opening.promise
  const promise = (async () => {
    await mkdir(root, { recursive: true }); await mkdir(join(root, 'audio'), { recursive: true })
    // No decoder can own a staging file before this one-time initialization.
    // Remove only abandoned downloader files left by an interrupted app exit.
    for (const name of await readdir(join(root, 'audio'))) {
      if (!/^download-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.tmp$/i.test(name)) continue
      const path = join(root, 'audio', name), info = await lstat(path).catch(() => undefined)
      if (info?.isFile() && !info.isSymbolicLink()) await unlink(path).catch(() => {})
    }
    return database()
  })()
  opening = { root, promise }
  try { return await promise }
  finally { if (opening?.promise === promise) opening = undefined }
}

function ownedPath(root: string, path: string): boolean {
  return dirname(resolve(path)) === resolve(root, 'audio') && /^[a-f0-9]{64}\.[a-z0-9]{2,5}$/i.test(basename(path))
}

export function cancelWebPreparation(owner: number, requestId?: string): boolean {
  const job = jobs.get(owner)
  if (!job || (requestId !== undefined && requestId !== job.id)) return false
  job.controller.abort(); return true
}

export function releaseWebSelection(owner: number): void {
  cancelWebPreparation(owner); selected.delete(owner)
}

export function closeWebMedia(): void {
  for (const job of jobs.values()) job.controller.abort()
  store?.db.close(); store = undefined; selected.clear()
}

function assetRow(sound: WebAudioAsset['sound'], row: SoundRow): WebAudioAsset {
  return { sound, row: { ...row, filename: sound.filename || row.filename,
    metadata: { ...row.metadata, description: mediaDescription(row.metadata) || sound.description || sound.title,
      library: row.metadata?.library || sound.source, source: row.metadata?.source || sound.creator || sound.source } } }
}

async function verified(record: Stored, root: string, signal?: AbortSignal): Promise<boolean> {
  if (!ownedPath(root, record.path)) return false
  try {
    const info = await lstat(record.path)
    if (!info.isFile() || info.isSymbolicLink() || info.size !== record.bytes) return false
    const identity = await readMediaIdentity(record.path, { signal })
    return identity.bytes === record.bytes && identity.sha256 === record.sha256
  } catch (error) { if (signal?.aborted) throw error; return false }
}

async function trimCache(): Promise<void> {
  const state = database()
  const protectedPaths = new Set([...selected.values(), ...leases.keys()])
  const accesses = new Map((state.db.prepare('SELECT path, MAX(checked) AS time FROM web_assets GROUP BY path').all() as
    { path: string; time: number }[]).map(item => [item.path, item.time]))
  let total = 0
  const files: { path: string; size: number; time: number }[] = []
  for (const name of await readdir(join(state.root, 'audio'))) {
    const path = join(state.root, 'audio', name)
    if (!ownedPath(state.root, path)) continue
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile()) continue
    const size = Math.max(info.size, (info.blocks ?? 0) * 512, Math.ceil(info.size / 4096) * 4096)
    total += size; files.push({ path, size, time: accesses.get(path) ?? info.mtimeMs })
  }
  files.sort((a, b) => a.time - b.time)
  for (const file of files) {
    if (total <= CACHE_BYTES) break
    if (protectedPaths.has(file.path)) continue
    try {
      await unlink(file.path); total -= file.size
      state.db.prepare('UPDATE sounds SET missing=1 WHERE path=?').run(file.path)
    } catch { /* Never remove non-cache files or fail the selected preview for eviction. */ }
  }
}

async function registerFile(record: TrustedWebSound, path: string, identity: { bytes: number; sha256: string }, url: string, headers: { etag?: string; modified?: string }, signal: AbortSignal): Promise<WebAudioAsset> {
  const state = database()
  const info = await previewInfo(path, signal)
  const metadata = (await readCatalogMedia(path, identity.bytes)).metadata
  signal.throwIfAborted()
  insertSounds(state.db, [{ path, filename: record.sound.filename || basename(path), duration: info.duration,
    channels: info.channels, sample_rate: info.sampleRate, filesize: identity.bytes,
    category: metadata.category || 'Uncategorized', subcategory: metadata.subcategory || null, confidence: metadata.category ? 1 : 0,
    matched_terms: [], folder: '', metadata, catalogVersion: CATALOG_METADATA_VERSION }])
  state.db.prepare(`INSERT INTO web_assets VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    path=excluded.path,sha256=excluded.sha256,bytes=excluded.bytes,descriptor=excluded.descriptor,
    checked=excluded.checked,etag=excluded.etag,modified=excluded.modified,url=excluded.url`).run(
    record.sound.id, path, identity.sha256, identity.bytes, JSON.stringify(record.sound), Date.now(), headers.etag ?? null, headers.modified ?? null, url)
  return assetRow(record.sound, getSoundByPath(state.db, path)!)
}

export async function prepareWebSound(owner: number, id: string, requestId: string, progress: (update: WebDownloadProgress) => void): Promise<WebAudioAsset> {
  if (typeof requestId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)) throw new Error('Invalid Internet download request.')
  const record = trustedWebSound(id)
  cancelWebPreparation(owner); selected.delete(owner)
  const job = { id: requestId, controller: new AbortController() }; jobs.set(owner, job)
  const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(300000)])
  let temporary: string | undefined
  try {
    const state = await directories()
    signal.throwIfAborted()
    const previous = state.db.prepare('SELECT * FROM web_assets WHERE id=?').get(id) as Stored | undefined
    const cached = previous && await verified(previous, state.root, signal)
    if (cached && record.seen <= previous.checked) {
      selected.set(owner, previous.path)
      state.db.prepare('UPDATE web_assets SET checked=?,descriptor=? WHERE id=?').run(Date.now(), JSON.stringify(record.sound), id)
      state.db.prepare('UPDATE sounds SET missing=0 WHERE path=?').run(previous.path)
      return assetRow(record.sound, getSoundByPath(state.db, previous.path)!)
    }
    progress({ requestId, completed: 0, message: 'Resolving Internet audio…' })
    const sourceUrl = await resolveWebMedia(record, signal)
    const validators = cached && previous.url === sourceUrl && (previous.etag || previous.modified)
      ? { etag: previous.etag ?? undefined, modified: previous.modified ?? undefined } : {}
    const originalFreesound = record.sound.provider === 'freesound' && record.sound.rendition === 'original'
    let accessToken = originalFreesound ? await freesoundAccessToken() : undefined
    const download = (): ReturnType<typeof openWebAudio> => openWebAudio(sourceUrl, signal, { ...validators, freesoundAccessToken: accessToken })
    let opened: Awaited<ReturnType<typeof openWebAudio>>
    try { opened = await download() }
    catch (error) {
      if (!originalFreesound || !(error instanceof AudioDownloadHttpError) || !error.authenticationRejected || !accessToken) throw error
      accessToken = await freesoundAccessToken(accessToken)
      try { opened = await download() }
      catch (retryError) {
        if (retryError instanceof AudioDownloadHttpError && retryError.authenticationRejected) {
          await rejectFreesoundAccess(accessToken)
          throw new Error('Freesound rejected original-file access. Connect again in Settings → API Keys.')
        }
        throw retryError
      }
    }
    const response = opened.response
    if (response.statusCode === 304) {
      response.resume()
      if (!cached || !previous) throw new Error('The remote cache validator has no verified local audio.')
      const asset = await registerFile(record, previous.path, previous, sourceUrl,
        { etag: previous.etag ?? undefined, modified: previous.modified ?? undefined }, signal)
      selected.set(owner, previous.path); return asset
    }
    const length = Number(response.headers['content-length']), total = Number.isSafeInteger(length) && length > 0 ? length : undefined
    if (total && total > MAX_AUDIO_BYTES) { response.destroy(); throw new Error('This Internet audio exceeds the 256 MB per-file limit.') }
    const type = String(response.headers['content-type'] ?? '').toLowerCase()
    if (/text\/|application\/(?:json|xml)/.test(type)) { response.destroy(); throw new Error('The source returned a web page instead of audio.') }
    temporary = join(state.root, 'audio', `download-${randomUUID()}.tmp`)
    const output = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
    const hash = createHash('sha256'); let bytes = 0, lastNotice = 0
    const abort = (): void => { response.destroy(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    try {
      for await (const chunk of response) {
        signal.throwIfAborted()
        const data = Buffer.from(chunk); bytes += data.length
        if (bytes > MAX_AUDIO_BYTES) throw new Error('This Internet audio exceeds the 256 MB per-file limit.')
        hash.update(data)
        let offset = 0
        while (offset < data.length) offset += (await output.write(data, offset, data.length - offset)).bytesWritten
        if (Date.now() - lastNotice > 100 || (total && bytes === total)) {
          lastNotice = Date.now()
          progress({ requestId, completed: bytes, total, message: record.sound.rendition === 'preview' ? 'Downloading audio preview…' : 'Downloading source audio…' })
        }
      }
      if (!bytes || (total && bytes !== total)) throw new Error('The audio download was incomplete.')
      await output.sync()
    } finally { signal.removeEventListener('abort', abort); response.destroy(); await output.close() }
    signal.throwIfAborted()
    const sha256 = hash.digest('hex')
    // Decode only the format before publishing; invalid downloads leave no cache file.
    await previewInfo(temporary, signal)
    let extension = extname(new URL(opened.url).pathname).toLowerCase()
    if (extension === '.wave') extension = '.wav'
    if (!extensions.has(extension)) extension = extname(record.sound.filename).toLowerCase()
    if (extension === '.wave') extension = '.wav'
    if (!extensions.has(extension)) extension = type.includes('wav') ? '.wav' : type.includes('flac') ? '.flac' : type.includes('ogg') ? '.ogg' : type.includes('mp4') ? '.m4a' : '.mp3'
    const path = join(state.root, 'audio', sha256 + extension)
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      try { await link(temporary, path); break }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EINVAL'].includes(code ?? '')) {
          try { await copyFile(temporary, path, constants.COPYFILE_EXCL); break }
          catch (copyError) { if ((copyError as NodeJS.ErrnoException).code !== 'EEXIST') throw copyError }
        } else if (code !== 'EEXIST') throw error
        const existing = await lstat(path)
        if (!existing.isFile() || existing.isSymbolicLink()) throw new Error('The Internet cache path is not a regular file.')
        const identity = await readMediaIdentity(path, { signal })
        if (identity.sha256 === sha256 && identity.bytes === bytes) break
        if (attempt || leases.has(path) || [...selected.values()].includes(path))
          throw new Error('An active Internet cache file changed. Retry after the current operation.')
        // This is a corrupt disposable cache copy, never a soundbank/session file.
        if (!ownedPath(state.root, path)) throw new Error('Invalid Internet cache path.')
        await unlink(path)
      }
    }
    await unlink(temporary); temporary = undefined
    signal.throwIfAborted()
    progress({ requestId, completed: bytes, total: bytes, message: 'Reading downloaded audio format…' })
    const asset = await registerFile(record, path, { bytes, sha256 }, sourceUrl,
      { etag: typeof response.headers.etag === 'string' ? response.headers.etag : undefined,
        modified: typeof response.headers['last-modified'] === 'string' ? response.headers['last-modified'] : undefined }, signal)
    selected.set(owner, path)
    await trimCache()
    signal.throwIfAborted()
    return asset
  } finally {
    if (temporary) await unlink(temporary).catch(() => {})
    if (jobs.get(owner) === job) jobs.delete(owner)
  }
}

export async function webSpotSource(id: unknown, path: unknown): Promise<{
  row: SoundRow; filename: string; folder: string; identity: { bytes: number; sha256: string }; naming: MediaNameFields; origin: WebMediaOrigin; release: () => void
}> {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof path !== 'string') throw new Error('Choose a downloaded Internet result.')
  const state = await directories(), record = state.db.prepare('SELECT * FROM web_assets WHERE id=?').get(id) as Stored | undefined
  if (!record || record.path !== path || !ownedPath(state.root, path)) throw new Error('The Internet media changed. Select the result again.')
  leases.set(path, (leases.get(path) ?? 0) + 1)
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    const count = (leases.get(path) ?? 1) - 1
    if (count) leases.set(path, count); else leases.delete(path)
  }
  try {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size !== record.bytes || !basename(path).startsWith(record.sha256 + '.'))
    throw new Error('The Internet media changed. Select the result again.')
  const row = getSoundByPath(state.db, path)
  if (!row) throw new Error('Internet audio is not registered.')
  const sound = JSON.parse(record.descriptor) as WebAudioAsset['sound']
  return { row, filename: state.filename, folder: INTERNET_LIBRARY,
    identity: { bytes: record.bytes, sha256: record.sha256 },
    naming: { description: mediaDescription(row.metadata) || sound.description || sound.title, library: row.metadata?.library || sound.source,
      source: row.metadata?.source || sound.creator || sound.source, category: row.metadata?.category, fallback: sound.filename },
    origin: { title: sound.title, creator: sound.creator, source: sound.source, page: sound.page,
      license: sound.license, licenseUrl: sound.licenseUrl, mediaUrl: record.url, rendition: sound.rendition },
    release }
  } catch (error) { release(); throw error }
}
