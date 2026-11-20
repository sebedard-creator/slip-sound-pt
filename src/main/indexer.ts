import { randomUUID } from 'node:crypto'
import { lstat, opendir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { BigIntStats } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { ScanResult } from '../shared/catalog'
import { insertSounds, reconcileSplitSources, relativeFolder, type InsertableSound } from './db'
import { audioSourceVersion, splitAudioSource, type SplitAudioSource } from './audioSource'
import { CATALOG_METADATA_VERSION, readCatalogMedia } from './mediaMetadata'

const AUDIO_EXTS = new Set(['.wav', '.bwf', '.mp3', '.ogg', '.flac', '.aiff', '.aif', '.m4a'])
const BATCH_SIZE = 250

export async function sourceIdentity(root: string): Promise<{ key: string; device: bigint }> {
  const info = await stat(root, { bigint: true })
  if (!info.isDirectory()) throw new Error('The media source is not a folder')
  return { key: `${info.dev}:${info.ino}:${info.birthtimeNs}`, device: info.dev }
}

export function sameSourceIdentity(left: string, right: string): boolean {
  if (left === right) return true
  if (process.platform !== 'darwin') return false

  const pattern = /^(\d+:\d+:)(-?\d+)$/
  const a = pattern.exec(left)
  const b = pattern.exec(right)
  if (!a || !b || a[1] !== b[1]) return false

  // macOS runtimes can round the same APFS birth time by a fraction of a microsecond.
  const difference = BigInt(a[2]) - BigInt(b[2])
  return difference > -1000n && difference < 1000n
}

export async function reindexFolder(
  db: DatabaseSync,
  root: string,
  onProgress?: (done: number, total: number) => void,
  expectedIdentity?: string
): Promise<ScanResult> {
  const start = Date.now()
  const token = randomUUID()
  const version = CATALOG_METADATA_VERSION
  const identify = async (): Promise<boolean> => {
    try {
      return sameSourceIdentity((await sourceIdentity(root)).key, identity.key)
    } catch {
      return false
    }
  }
  let identity
  try {
    identity = await sourceIdentity(root)
  } catch {
    return { fileCount: 0, durationMs: Date.now() - start, complete: false, errors: 1 }
  }
  if (expectedIdentity && !sameSourceIdentity(identity.key, expectedIdentity)) {
    return { fileCount: 0, durationMs: Date.now() - start, complete: false, errors: 1 }
  }

  const old = db.prepare('SELECT file_key, catalog_version FROM sounds WHERE path = ?')
  const touch = db.prepare('UPDATE sounds SET scan_token = ?, missing = 0 WHERE path = ?')
  const unchanged: string[] = []
  const changed: InsertableSound[] = []
  let errors = 0
  let fileCount = 0
  const groups = new Map<string, SplitAudioSource>()

  const flush = async (): Promise<boolean> => {
    if (!(await identify())) return false
    if (changed.length) insertSounds(db, changed.splice(0))
    if (unchanged.length) {
      db.exec('BEGIN')
      try {
        for (const path of unchanged) touch.run(token, path)
        db.exec('COMMIT')
        unchanged.length = 0
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    onProgress?.(fileCount, 0)
    return true
  }

  // Directory handles stream entries. Walk only the selected filesystem and
  // ignore symlinks so a library cannot silently cross into another source.
  async function* files(directory: string): AsyncGenerator<string> {
    try {
      const info = await lstat(directory, { bigint: true })
      if (!info.isDirectory() || info.dev !== identity.device) {
        errors++
        return
      }
      const handle = await opendir(directory)
      for await (const entry of handle) {
        if (entry.name.startsWith('.')) continue
        const path = join(directory, entry.name)
        if (entry.isDirectory()) yield* files(path)
        else if (entry.isFile() && AUDIO_EXTS.has(extname(path).toLowerCase())) yield path
      }
    } catch {
      errors++
    }
  }

  const fileKey = (info: BigIntStats): string =>
    `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`

  for await (const path of files(root)) {
    try {
      const info = await lstat(path, { bigint: true })
      if (!info.isFile() || info.dev !== identity.device) {
        errors++
        continue
      }
      const key = fileKey(info)
      if (/\.L\.(wav|bwf)$/i.test(path)) {
        const group = await splitAudioSource(path)
        if (group) groups.set(group.primary, group)
      }
      const previous = old.get(path)
      if (previous?.file_key === key && previous.catalog_version === version) {
        unchanged.push(path)
      } else {
        const { audio, metadata } = await readCatalogMedia(path, Number(info.size))
        const verified = await lstat(path, { bigint: true })
        if (verified.dev !== info.dev || !verified.isFile() || fileKey(verified) !== key) {
          errors++
          continue
        }
        changed.push({
          path,
          filename: basename(path),
          duration: audio.duration,
          channels: audio.channels,
          sample_rate: audio.sampleRate,
          filesize: Number(info.size),
          category: metadata.category ?? 'Uncategorized',
          subcategory: metadata.subcategory ?? null,
          confidence: metadata.category ? 1 : 0,
          matched_terms: [],
          folder: relativeFolder(root, path),
          metadata,
          mtime: Number(info.mtimeMs),
          fileKey: key,
          scanToken: token,
          catalogVersion: version
        })
      }
      fileCount++
    } catch {
      errors++
    }
    if (changed.length + unchanged.length >= BATCH_SIZE && !(await flush())) {
      return { fileCount, durationMs: Date.now() - start, complete: false, errors: errors + 1 }
    }
  }

  if (!(await flush())) errors++
  if (!errors) {
    for (const group of groups.values()) {
      try {
        if ((await audioSourceVersion(group.primary)) !== group.version) errors++
      } catch {
        errors++
      }
    }
  }
  if (!errors) {
    reconcileSplitSources(db, [...groups.values()])
    // Only a complete walk may mark an absent file. Keep the record and user edits.
    db.prepare('UPDATE sounds SET missing = 1 WHERE missing = 0 AND scan_token IS NOT ?').run(token)
    db.exec("INSERT INTO sounds_fts(sounds_fts) VALUES ('optimize'); PRAGMA optimize")
  }
  return { fileCount, durationMs: Date.now() - start, complete: errors === 0, errors }
}
