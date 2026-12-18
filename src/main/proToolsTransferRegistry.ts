import { createHash } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ProToolsTransfer } from '../shared/proTools'
import type { WebMediaOrigin } from '../shared/webSounds'

export const TRANSFER_REGISTRY = 'transfers.sqlite'

export type TransferMetadata = {
  source: string
  preserveHandles: boolean
  mediaKey: string
  renderedIdentities: { bytes: number; sha256: string }[]
  varispeed: number
  preservePitch?: boolean
  verb?: import('../shared/verb').Verb
  phat?: boolean
  sumToMono: boolean
  clipGainDb?: number
  padLfe?: boolean
  origin?: WebMediaOrigin
  renderMode: 'copy' | 'convert'
}

export async function transferRegistryFolder(destination: string): Promise<string> {
  const folder = join(destination, '.slip-sound')
  try {
    await mkdir(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (!(await lstat(folder)).isDirectory())
    throw new Error('The Slip Sound PT registry folder must be a real directory, not a symbolic link.')
  return folder
}

// Persistent records describe transfers; they never establish that audio is safe to reference.
// Only identities obtained from the source/render and verified against the WAV can do that.
export class ProToolsTransferRegistry {
  private constructor(private readonly db: DatabaseSync) {}

  static async open(folder: string): Promise<ProToolsTransferRegistry> {
    const filename = join(folder, TRANSFER_REGISTRY)
    try {
      if (!(await lstat(filename)).isFile())
        throw new Error('The Slip Sound PT transfer registry must be a regular file.')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const db = new DatabaseSync(filename)
    try {
      // DELETE keeps SQLite's temporary journal inside the shared hidden folder.
      // Fail promptly on another writer rather than block Electron's main thread.
      db.exec(
        'PRAGMA busy_timeout=0; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;'
      )
      const version = db.prepare('PRAGMA user_version').get()!.user_version
      if (version !== 0 && version !== 1)
        throw new Error('This transfer registry requires a newer version of Slip Sound PT.')
      if (version === 0) {
        db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE media (
            id INTEGER PRIMARY KEY,
            media_key TEXT NOT NULL,
            representation TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            details TEXT NOT NULL,
            UNIQUE(media_key, representation, fingerprint)
          );
          CREATE INDEX media_lookup ON media(media_key, representation, id DESC);
          CREATE TABLE transfers (
            id TEXT PRIMARY KEY,
            media_id INTEGER NOT NULL REFERENCES media(id),
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            details TEXT NOT NULL
          );
          CREATE INDEX transfers_media ON transfers(media_id);
          PRAGMA user_version=1;
          COMMIT;
        `)
      }
      return new ProToolsTransferRegistry(db)
    } catch (error) {
      db.close()
      throw error
    }
  }

  begin(): void {
    try {
      // Also protects publication/rollback from another running SS process.
      this.db.exec('BEGIN IMMEDIATE')
    } catch (cause) {
      throw new Error('The session transfer registry is busy or unavailable. Try again.', { cause })
    }
  }

  candidateNames(
    mediaKey: string,
    representation: string,
    expected: string[]
  ): string[] | undefined {
    const row = this.db
      .prepare(
        `SELECT details FROM media
      WHERE media_key=? AND representation=? ORDER BY id DESC LIMIT 1`
      )
      .get(mediaKey, representation)
    if (!row) return undefined
    try {
      const { files } = JSON.parse(row.details as string)
      if (!Array.isArray(files) || files.length !== expected.length) return undefined
      // The registry is only a location hint. Never accept paths outside Audio Files,
      // or let a damaged record redirect a channel to a different representation.
      const normalized = (name: string): string =>
        name.replace(/_[a-f0-9]{12}(?=(?:\.[LR]|_CH\d{2})?\.wav$)/i, '_UID')
      if (
        !files.every(
          (file, index) =>
            typeof file.path === 'string' &&
            !/[\\/]/.test(file.path) &&
            !file.path.startsWith('.') &&
            normalized(file.path) === normalized(expected[index])
        )
      )
        return undefined
      return files.map((file) => file.path)
    } catch {
      return undefined
    }
  }

  record(transfer: ProToolsTransfer, metadata: TransferMetadata): void {
    const { id, files, startSample, endSample, clipRegion, spot } = transfer
    const { source, preserveHandles, mediaKey, renderedIdentities, ...processing } = metadata
    const representation = files.length > 1 ? 'split-mono' : 'interleaved'
    // Store the clean rendered identities, not fingerprints of metadata rewritten by
    // Pro Tools. Repeated spots therefore retain one media row even after PT imports.
    const details = JSON.stringify({
      sourceSampleRate: transfer.sourceSampleRate,
      sourceChannels: transfer.sourceChannels,
      sourceChannelMask: transfer.sourceChannelMask,
      sourceIdentity: transfer.sourceIdentity,
      outputFrames: transfer.outputFrames,
      profile: { ...transfer.profile, channels: representation },
      ...processing,
      mediaKey,
      files: files.map((file, index) => ({
        ...file,
        ...renderedIdentities[index],
        path: basename(file.path)
      }))
    })
    const fingerprint = createHash('sha256').update(details).digest('hex')
    this.db
      .prepare(
        `INSERT INTO media(media_key, representation, fingerprint, details)
      VALUES(?, ?, ?, ?) ON CONFLICT(media_key, representation, fingerprint)
      DO UPDATE SET details=excluded.details WHERE details<>excluded.details`
      )
      .run(mediaKey, representation, fingerprint, details)
    const media = this.db
      .prepare(
        `SELECT id FROM media
      WHERE media_key=? AND representation=? AND fingerprint=?`
      )
      .get(mediaKey, representation, fingerprint)!
    this.db
      .prepare('INSERT INTO transfers(id, media_id, details) VALUES(?, ?, ?)')
      .run(
        id,
        media.id,
        JSON.stringify({
          source,
          preserveHandles,
          startSample,
          endSample,
          clipRegion,
          spot: spot && { mode: 'manual-bwf', unit: 'samples-since-midnight', ...spot }
        })
      )
  }

  commit(): void {
    this.db.exec('COMMIT')
  }

  rollback(): void {
    if (this.db.isTransaction) this.db.exec('ROLLBACK')
  }

  close(): void {
    this.db.close()
  }
}
