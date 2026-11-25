import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ProToolsTransfer } from '../shared/proTools'
import {
  ProToolsTransferRegistry,
  TRANSFER_REGISTRY,
  transferRegistryFolder,
  type TransferMetadata
} from './proToolsTransferRegistry'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'slip-transfer-registry-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function fixture(folder: string): { transfer: ProToolsTransfer; metadata: TransferMetadata } {
  const identity = { bytes: 1000, sha256: 'a'.repeat(64) }
  return {
    transfer: {
      id: randomUUID(),
      folder,
      files: [
        { path: join(root, 'Sound_123456abcdef.wav'), channels: 2, channelMask: 3, ...identity }
      ],
      sourceSampleRate: 48000,
      sourceChannels: 2,
      sourceChannelMask: 3,
      sourceIdentity: identity,
      startSample: 0,
      endSample: null,
      outputFrames: 240,
      profile: { sampleRate: 48000, bitDepth: 16, channels: 'interleaved' }
    },
    metadata: {
      source: 'source.wav',
      mediaKey: 'b'.repeat(64),
      preserveHandles: true,
      renderedIdentities: [identity],
      varispeed: 1,
      sumToMono: false,
      renderMode: 'copy'
    }
  }
}

it('indexes 5,001 media and records 10,000 transfers without duplicating repeated media', async () => {
  const folder = await transferRegistryFolder(root)
  const registry = await ProToolsTransferRegistry.open(folder)
  const { transfer, metadata } = fixture(folder)
  try {
    // Populate a large history without benchmarking per-volume fsync latency.
    // Publication and interruption safety are exercised by the transaction tests.
    registry.begin()
    for (let index = 0; index < 10000; index++) {
      registry.record(
        { ...transfer, id: randomUUID(), startSample: index },
        index < 5000 ? { ...metadata, mediaKey: index.toString(16).padStart(64, '0') } : metadata
      )
    }
    registry.commit()
    expect(
      registry.candidateNames(metadata.mediaKey, 'interleaved', ['Sound_123456abcdef.wav'])
    ).toEqual(['Sound_123456abcdef.wav'])
  } finally {
    registry.close()
  }
  const db = new DatabaseSync(join(folder, TRANSFER_REGISTRY), { readOnly: true })
  try {
    expect(db.prepare('SELECT count(*) AS n FROM media').get()!.n).toBe(5001)
    expect(db.prepare('SELECT count(*) AS n FROM transfers').get()!.n).toBe(10000)
    expect(db.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok')
    expect(
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT details FROM media
      WHERE media_key=? AND representation=? ORDER BY id DESC LIMIT 1`
        )
        .all(metadata.mediaKey, 'interleaved')
        .map((row) => row.detail)
        .join(' ')
    ).toContain('USING INDEX media_lookup')
  } finally {
    db.close()
  }
  expect(await readdir(root)).toEqual(['.slip-sound'])
  expect(await readdir(folder)).toEqual([TRANSFER_REGISTRY])
}, 60000)

it('rolls back interrupted records and prevents another connection from publishing during a transfer', async () => {
  const folder = await transferRegistryFolder(root)
  const first = await ProToolsTransferRegistry.open(folder)
  const second = await ProToolsTransferRegistry.open(folder)
  const { transfer, metadata } = fixture(folder)
  try {
    first.begin()
    first.record(transfer, metadata)
    expect(() => second.begin()).toThrow('busy or unavailable')
    first.rollback()
    second.begin()
    second.record(transfer, metadata)
    second.commit()
    first.begin()
    first.record({ ...transfer, id: randomUUID() }, metadata)
    // Closing an interrupted writer rolls back its uncommitted transfer.
  } finally {
    first.close()
    second.close()
  }
  const db = new DatabaseSync(join(folder, TRANSFER_REGISTRY), { readOnly: true })
  try {
    expect(db.prepare('SELECT count(*) AS n FROM media').get()!.n).toBe(1)
    expect(db.prepare('SELECT count(*) AS n FROM transfers').get()!.n).toBe(1)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})

it('rejects a registry folder that is a link to another location', async () => {
  const target = await mkdtemp(join(tmpdir(), 'slip-registry-target-'))
  try {
    await symlink(
      target,
      join(root, '.slip-sound'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(transferRegistryFolder(root)).rejects.toThrow('real directory')
    expect(await readdir(target)).toEqual([])
  } finally {
    // Remove the link itself before removing the separately owned target.
    await rm(join(root, '.slip-sound'), { recursive: true })
    await rm(target, { recursive: true })
  }
})

it('leaves a damaged or newer registry untouched and refuses to write into it', async () => {
  const folder = await transferRegistryFolder(root)
  const filename = join(folder, TRANSFER_REGISTRY)
  await writeFile(filename, 'not a SQLite database')
  await expect(ProToolsTransferRegistry.open(folder)).rejects.toThrow()
  await rm(filename)
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA user_version=2')
  db.close()
  await expect(ProToolsTransferRegistry.open(folder)).rejects.toThrow('newer version')
  const check = new DatabaseSync(filename, { readOnly: true })
  try {
    expect(check.prepare('PRAGMA user_version').get()!.user_version).toBe(2)
  } finally {
    check.close()
  }
})
