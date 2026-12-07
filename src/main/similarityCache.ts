import { constants } from 'node:fs'
import { lstat, open, rename, unlink, readdir } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { SIMILARITY_DIMENSIONS, SIMILARITY_FORMAT } from '../shared/similarity'

export interface SimilarityCacheData {
  values: Float32Array<ArrayBuffer>
  ids: number[]
  fingerprints: string[]
}
export interface SimilarityCacheVersion { token: string; rows: number }
type Progress = (done: number, total: number) => void

const HEADER_BYTES = 128
const CHUNK_BYTES = 8 * 1024 * 1024
const ROW_BYTES = SIMILARITY_DIMENSIONS * 4
const MAGIC = 'SSPTSC01'
const FORMAT = createHash('sha256').update(SIMILARITY_FORMAT).digest()
const PARTIAL_SUFFIX = /^(\d+)\.[a-f0-9-]{36}\.partial$/

export function similarityIndexPath(root: string, catalog: string): string {
  return join(root, 'indexes', basename(catalog))
}

export function similarityCachePath(index: string): string {
  return index + '.search-cache'
}

export async function removeSimilarityIndex(root: string, catalog: string): Promise<void> {
  const index = similarityIndexPath(root, catalog)
  const folder = dirname(index)
  for (const directory of [root, folder]) {
    const info = await lstat(directory).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (!info) return
    if (!info.isDirectory()) throw new Error('Invalid similarity index location')
  }

  const filename = basename(index), cache = basename(similarityCachePath(index))
  const partialPrefix = cache + '.'
  const ownedNames = new Set([filename, filename + '-wal', filename + '-shm', filename + '-journal', cache])
  const owned = (await readdir(folder, { withFileTypes: true })).filter(entry =>
    ownedNames.has(entry.name) ||
    (entry.name.startsWith(partialPrefix) && PARTIAL_SUFFIX.test(entry.name.slice(partialPrefix.length))))
  if (owned.some(entry => !entry.isFile())) throw new Error('Invalid similarity index file')

  for (const entry of owned) {
    await unlink(join(folder, entry.name)).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

async function cleanInterruptedWrites(path: string): Promise<void> {
  const folder = resolve(dirname(path)), prefix = basename(path) + '.'
  const entries = await readdir(folder, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(prefix)) continue
    const match = PARTIAL_SUFFIX.exec(entry.name.slice(prefix.length))
    if (!match) continue
    const owner = Number(match[1])
    if (!Number.isSafeInteger(owner) || owner < 1 || owner > 2147483647) continue
    try { process.kill(owner, 0); continue }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue }
    const target = resolve(join(folder, entry.name))
    if (dirname(target) === folder) await unlink(target).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

async function readExactly(file: FileHandle, bytes: Buffer, position: number, signal: AbortSignal): Promise<void> {
  let done = 0
  while (done < bytes.length) {
    signal.throwIfAborted()
    const result = await file.read(bytes, done, bytes.length - done, position + done)
    if (!result.bytesRead) throw new Error('Incomplete similarity search cache.')
    done += result.bytesRead
  }
}

async function writeExactly(file: FileHandle, bytes: Buffer, position: number, signal: AbortSignal): Promise<void> {
  let done = 0
  while (done < bytes.length) {
    signal.throwIfAborted()
    const result = await file.write(bytes, done, bytes.length - done, position + done)
    if (!result.bytesWritten) throw new Error('Could not write the similarity search cache.')
    done += result.bytesWritten
  }
}

// This is a disposable derivative. The SQLite signatures remain authoritative.
// Read directly into the final float32 matrix, avoiding per-vector decoding,
// normalization and temporary copies on every application/library opening.
export async function readSimilarityCache(path: string, version: SimilarityCacheVersion, signal: AbortSignal,
  progress: Progress, cooperate: () => Promise<void>): Promise<SimilarityCacheData | undefined> {
  let file: FileHandle | undefined
  try {
    signal.throwIfAborted()
    await cleanInterruptedWrites(path).catch(error => { if (error.code !== 'ENOENT') console.warn('Could not clean interrupted similarity cache writes', error) })
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < HEADER_BYTES) return undefined
    const header = Buffer.alloc(HEADER_BYTES)
    await readExactly(file, header, 0, signal)
    const rows = header.readUInt32LE(12), metadataBytes = header.readUInt32LE(16)
    if (header.toString('ascii', 0, 8) !== MAGIC || header.readUInt32LE(8) !== SIMILARITY_DIMENSIONS ||
        rows !== version.rows || header.toString('ascii', 20, 52) !== version.token ||
        !header.subarray(52, 84).equals(FORMAT) ||
        metadataBytes < 2 || metadataBytes > Math.min(512 * 1024 * 1024, rows * 1024 + 1024) ||
        stat.size !== HEADER_BYTES + metadataBytes + rows * ROW_BYTES) return undefined
    progress(0, rows)
    await cooperate(); signal.throwIfAborted()
    const metadata = Buffer.alloc(metadataBytes), hash = createHash('sha256')
    await readExactly(file, metadata, HEADER_BYTES, signal)
    hash.update(metadata)
    const values = new Float32Array(rows * SIMILARITY_DIMENSIONS)
    const bytes = Buffer.from(values.buffer, values.byteOffset, values.byteLength)
    for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
      await cooperate(); signal.throwIfAborted()
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + CHUNK_BYTES))
      await readExactly(file, chunk, HEADER_BYTES + metadataBytes + offset, signal)
      hash.update(chunk)
      progress(Math.floor((offset + chunk.length) / ROW_BYTES), rows)
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    if (!hash.digest().equals(header.subarray(84, 116))) return undefined
    const data = JSON.parse(metadata.toString('utf8')) as { ids?: unknown; fingerprints?: unknown }
    if (!Array.isArray(data.ids) || !Array.isArray(data.fingerprints) || data.ids.length !== rows || data.fingerprints.length !== rows)
      return undefined
    const seen = new Set<number>()
    for (let i = 0; i < rows; i++) {
      const id = data.ids[i]
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id) || typeof data.fingerprints[i] !== 'string') return undefined
      seen.add(id)
      if (i % 8192 === 0) { await cooperate(); signal.throwIfAborted() }
    }
    signal.throwIfAborted()
    return { values, ids: data.ids, fingerprints: data.fingerprints }
  } catch (error) {
    signal.throwIfAborted()
    // A missing, old or damaged cache is rebuilt from verified SQLite vectors.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Similarity search cache could not be read; rebuilding.', error)
    return undefined
  } finally { await file?.close().catch(error => console.warn('Could not close similarity search cache', error)) }
}

export async function writeSimilarityCache(path: string, version: SimilarityCacheVersion, data: SimilarityCacheData,
  signal: AbortSignal, progress: Progress, cooperate: () => Promise<void>): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.partial`
  let file: FileHandle | undefined
  try {
    signal.throwIfAborted()
    const metadata = Buffer.from(JSON.stringify({ ids: data.ids, fingerprints: data.fingerprints }))
    const bytes = Buffer.from(data.values.buffer, data.values.byteOffset, version.rows * ROW_BYTES)
    if (data.ids.length !== version.rows || data.fingerprints.length !== version.rows ||
        metadata.length > Math.min(512 * 1024 * 1024, version.rows * 1024 + 1024))
      throw new Error('Invalid similarity search cache dimensions.')
    file = await open(temporary, 'wx', 0o600)
    const header = Buffer.alloc(HEADER_BYTES), hash = createHash('sha256').update(metadata)
    await writeExactly(file, header, 0, signal)
    await writeExactly(file, metadata, HEADER_BYTES, signal)
    progress(0, version.rows)
    for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
      await cooperate(); signal.throwIfAborted()
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + CHUNK_BYTES))
      await writeExactly(file, chunk, HEADER_BYTES + metadata.length + offset, signal)
      hash.update(chunk)
      progress(Math.floor((offset + chunk.length) / ROW_BYTES), version.rows)
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    header.write(MAGIC, 0, 'ascii'); header.writeUInt32LE(SIMILARITY_DIMENSIONS, 8)
    header.writeUInt32LE(version.rows, 12); header.writeUInt32LE(metadata.length, 16)
    header.write(version.token, 20, 'ascii'); FORMAT.copy(header, 52); hash.digest().copy(header, 84)
    await writeExactly(file, header, 0, signal)
    await file.sync(); await file.close(); file = undefined
    signal.throwIfAborted()
    // Publish only a complete checksum-protected file; interruption never replaces
    // an earlier complete cache with a partially prepared one.
    await rename(temporary, path)
  } finally {
    await file?.close().catch(error => console.warn('Could not close incomplete similarity search cache', error))
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') console.warn('Could not remove incomplete similarity cache', error) })
  }
}
