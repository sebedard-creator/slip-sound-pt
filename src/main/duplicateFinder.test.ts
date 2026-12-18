import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rename,
  lstat,
  rm,
  utimes,
  unlink
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { OpenCatalog } from './catalogs'
import {
  openDatabase,
  insertSounds,
  getSoundByPath,
  reconcileSplitSources,
  searchSounds
} from './db'
import { sourceIdentity } from './indexer'
import { readCatalogMedia } from './mediaMetadata'
import { audioFileKey, audioSourceVersion, splitAudioSource } from './audioSource'
import { duplicateSource, exactAudio, identicalAudio } from './duplicateAudio'
import { DuplicateFinder } from './duplicateFinder'
import { getFfmpegPath } from './export'
import { openSimilarityIndex, saveSignature } from './similarityCore'
import * as peaks from './peaks'
import { MAX_DUPLICATE_SELECTION } from '../shared/duplicates'

const cache = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => cache.root } }))
let root: string, catalog: OpenCatalog, finder: DuplicateFinder
let trash: ReturnType<typeof vi.fn<(path: string) => Promise<void>>>
const bin = getFfmpegPath()!
const signal = (): AbortSignal => new AbortController().signal

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'slip-duplicate-'))
  cache.root = join(root, 'profile')
  const media = join(root, 'audio')
  await mkdir(media)
  await mkdir(join(root, 'trash'))
  const filename = join(root, 'catalog.sqlite')
  catalog = {
    filename,
    db: openDatabase(media, filename),
    source: { folder: media, identity: (await sourceIdentity(media)).key, openedAt: 1 }
  }
  trash = vi.fn(async (path) => {
    await rename(path, join(root, 'trash', randomUUID() + '-' + basename(path)))
  })
  finder = createFinder()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await finder?.close()
  catalog?.db.close()
  expect(dirname(root)).toBe(tmpdir())
  expect(basename(root).startsWith('slip-duplicate-')).toBe(true)
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
})
function createFinder(
  notify: ConstructorParameters<typeof DuplicateFinder>[3] = () => {}
): DuplicateFinder {
  return new DuplicateFinder(catalog, bin, join(root, 'similarity.sqlite'), notify, (path) =>
    trash(path)
  )
}
function wave(
  options: {
    channels?: number
    rate?: number
    frames?: number
    bits?: number
    delta?: number
    description?: string
    channel?: number
  } = {}
): Buffer {
  const {
    channels = 1,
    rate = 48000,
    frames = 240,
    bits = 16,
    delta = 0,
    description = '',
    channel = 0
  } = options
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ')
  fmt.writeUInt32LE(16, 4)
  fmt.writeUInt16LE(1, 8)
  fmt.writeUInt16LE(channels, 10)
  fmt.writeUInt32LE(rate, 12)
  fmt.writeUInt32LE((rate * channels * bits) / 8, 16)
  fmt.writeUInt16LE((channels * bits) / 8, 20)
  fmt.writeUInt16LE(bits, 22)
  const bext = Buffer.alloc(610)
  bext.write('bext')
  bext.writeUInt32LE(602, 4)
  bext.write(description, 8)
  const data = Buffer.alloc(8 + (frames * channels * bits) / 8)
  data.write('data')
  data.writeUInt32LE(data.length - 8, 4)
  for (let frame = 0; frame < frames; frame++)
    for (let c = 0; c < channels; c++) {
      const value =
        (bits === 32 ? 536870913 : 8000) +
        (c + channel) * 71 +
        (frame % 9) +
        (frame === frames - 1 ? delta : 0)
      if (bits === 32) data.writeInt32LE(value, 8 + (frame * channels + c) * 4)
      else data.writeInt16LE(value, 8 + (frame * channels + c) * 2)
    }
  const header = Buffer.alloc(12)
  header.write('RIFF')
  header.writeUInt32LE(4 + fmt.length + bext.length + data.length, 4)
  header.write('WAVE', 8)
  return Buffer.concat([header, fmt, bext, data])
}
async function add(name: string, options: Parameters<typeof wave>[0] = {}): Promise<number> {
  const path = join(catalog.source.folder, name)
  await writeFile(path, wave(options))
  return index(path)
}
async function index(path: string): Promise<number> {
  const info = await lstat(path, { bigint: true }),
    parsed = await readCatalogMedia(path, Number(info.size))
  insertSounds(catalog.db, [
    {
      path,
      filename: basename(path),
      duration: parsed.audio.duration,
      channels: parsed.audio.channels,
      sample_rate: parsed.audio.sampleRate,
      filesize: Number(info.size),
      category: 'Test',
      subcategory: null,
      confidence: 0,
      matched_terms: [],
      folder: '',
      metadata: parsed.metadata,
      fileKey: audioFileKey(info)
    }
  ])
  return Number(catalog.db.prepare('SELECT id FROM sounds WHERE path=?').get(path)?.id)
}
async function audio(id: number): Promise<Awaited<ReturnType<typeof exactAudio>>> {
  return exactAudio(bin, await duplicateSource(catalog, id), signal())
}
const request = (ids: number[]) => ({ session: finder.session, ids })

it('compares complete decoded audio across metadata and lossless encoding differences', async () => {
  const a = await add('first.wav', { description: 'Different description' }),
    b = await add('second.wav', { description: 'Other metadata' })
  const flac = join(catalog.source.folder, 'third.flac')
  await promisify(execFile)(bin, [
    '-v',
    'error',
    '-i',
    join(catalog.source.folder, 'first.wav'),
    '-c:a',
    'flac',
    flac
  ])
  const c = await index(flac)
  expect((await audio(a)).key).toBe((await audio(b)).key)
  expect((await audio(a)).key).toBe((await audio(c)).key)
  expect(
    await identicalAudio(
      bin,
      await duplicateSource(catalog, a),
      await duplicateSource(catalog, b),
      signal()
    )
  ).toBe(true)
  await finder.start()
  expect(finder.groups().groups[0].count).toBe(3)
  const members = await finder.members(finder.groups().groups[0].key)
  expect(
    new Set(members.members.map((member) => member.row.metadata?.description)).size
  ).toBeGreaterThan(1)
})

it('preselects all older copies using actual file dates, keeps the newest first and never moves audio during preparation', async () => {
  const older = await add('a-old.wav'),
    middle = await add('b-middle.wav'),
    newest = await add('z-newest.wav')
  const dates = ['2020-01-01', '2022-01-01', '2026-01-01'].map((value) => new Date(value))
  for (const [index, filename] of ['a-old.wav', 'b-middle.wav', 'z-newest.wav'].entries())
    await utimes(join(catalog.source.folder, filename), dates[index], dates[index])
  await finder.start()
  const original = await readFile(join(catalog.source.folder, 'z-newest.wav'))
  const task = finder.defaults()
  expect(finder.defaults()).toBe(task)
  const result = await task
  expect(result.cancelled).toBe(false)
  expect(result.selected.map((entry) => entry.id)).toEqual([older, middle])
  expect(result.keepers).toEqual([
    { id: newest, group: result.selected[0].group, modifiedAt: dates[2].getTime() }
  ])
  expect(result.skippedGroups).toBe(0)
  expect(result.limited).toBe(false)
  const members = await finder.members(result.keepers[0].group)
  expect(members.members.map((member) => member.row.id)).toEqual([newest, middle, older])
  expect(members.members[0].modifiedAt).toBe(dates[2].getTime())
  expect(trash).not.toHaveBeenCalled()
  expect(await readFile(join(catalog.source.folder, 'z-newest.wav'))).toEqual(original)
})

it('resolves equal modification dates deterministically without selecting every copy', async () => {
  const z = await add('z.wav'),
    a = await add('a.wav'),
    date = new Date('2025-01-01')
  for (const filename of ['z.wav', 'a.wav'])
    await utimes(join(catalog.source.folder, filename), date, date)
  await finder.start()
  const first = await finder.defaults(),
    second = await finder.defaults()
  expect(first.keepers.map((entry) => entry.id)).toEqual([a])
  expect(first.selected.map((entry) => entry.id)).toEqual([z])
  expect(second).toEqual(first)
})

it('uses the newest modified split channel as the date of the complete logical sound', async () => {
  const left = await add('dated.L.wav'),
    right = await add('dated.R.wav', { channel: 1 })
  const interleaved = await add('interleaved.wav', { channels: 2 })
  const dates = ['2020-01-01', '2026-01-01', '2024-01-01'].map((value) => new Date(value))
  for (const [index, filename] of ['dated.L.wav', 'dated.R.wav', 'interleaved.wav'].entries())
    await utimes(join(catalog.source.folder, filename), dates[index], dates[index])
  const split = await splitAudioSource(join(catalog.source.folder, 'dated.L.wav'))
  reconcileSplitSources(catalog.db, [split!])
  await finder.start()
  const result = await finder.defaults()
  expect(result.keepers.map((entry) => entry.id)).toEqual([left])
  expect(result.keepers[0].modifiedAt).toBe(dates[1].getTime())
  expect(result.selected.map((entry) => entry.id)).toEqual([interleaved])
  expect(result.selected.some((entry) => entry.id === right)).toBe(false)
})

it('leaves a whole group unchecked if a requested fresh file date cannot be read', async () => {
  await add('retained.wav')
  await add('missing.wav')
  await finder.start()
  await unlink(join(catalog.source.folder, 'missing.wav'))
  const result = await finder.defaults(true)
  expect(result.skippedGroups).toBe(1)
  expect(result.selected).toEqual([])
  expect(result.keepers).toEqual([])
  expect(trash).not.toHaveBeenCalled()
})

it('cancels and drains date preparation on Stop or library close without applying a partial selection', async () => {
  await add('a.wav')
  await add('b.wav')
  await finder.start()
  await finder.close()
  let stopping: Promise<void> | undefined
  finder = createFinder((status) => {
    if (status.phase === 'review')
      queueMicrotask(() => {
        stopping = finder.stop()
      })
  })
  expect((await finder.defaults()).cancelled).toBe(true)
  await stopping
  await finder.close()
  finder = createFinder()
  const pending = finder.defaults()
  await finder.close()
  expect((await pending).cancelled).toBe(true)
  expect(trash).not.toHaveBeenCalled()
})

it('backfills legacy date caches once and reuses them across restart without bypassing Trash verification', async () => {
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  catalog.db.exec('DELETE FROM duplicate_index.duplicate_dates')
  const first = await finder.defaults()
  expect(first.keepers).toHaveLength(1)
  expect(
    catalog.db.prepare('SELECT count(*) AS n FROM duplicate_index.duplicate_dates').get()!.n
  ).toBe(2)
  await finder.close()
  finder = createFinder()
  await rename(join(catalog.source.folder, 'a.wav'), join(root, 'moved-a.wav'))
  await rename(join(catalog.source.folder, 'b.wav'), join(root, 'moved-b.wav'))
  expect((await finder.defaults()).keepers).toEqual(first.keepers)
  const confirm = vi.fn(async () => true)
  const result = await finder.trash(request([a]), confirm)
  expect(result.failed.length).toBeGreaterThan(0)
  expect(confirm).not.toHaveBeenCalled()
  expect(trash).not.toHaveBeenCalled()
  const fresh = await finder.defaults(true)
  expect(fresh.skippedGroups).toBe(1)
  expect(fresh.selected).toEqual([])
})

it('reports preparation, confirmation, rechecking and moves with counters, returning the moved logical IDs', async () => {
  await finder.close()
  const progress: import('../shared/duplicates').DuplicateStatus[] = []
  finder = createFinder((status) => progress.push(status))
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  const result = await finder.trash(request([a]), async () => {
    expect(progress.some((status) => status.trashProgress?.stage === 'prepare')).toBe(true)
    return true
  })
  expect(result.movedIds).toEqual([a])
  expect(
    new Set(
      progress.flatMap((status) => (status.trashProgress ? [status.trashProgress.stage] : []))
    )
  ).toEqual(new Set(['prepare', 'confirm', 'recheck', 'verify', 'move']))
  expect(
    progress.every(
      (status) => !status.trashProgress || status.trashProgress.done <= status.trashProgress.total
    )
  ).toBe(true)
})

it('cancels preflight before native confirmation without moving any selected audio', async () => {
  await finder.close()
  finder = createFinder((status) => {
    if (status.trashProgress?.stage === 'prepare') queueMicrotask(() => finder.cancelTrash())
  })
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  const confirm = vi.fn(async () => true)
  const result = await finder.trash(request([a]), confirm)
  expect(result.cancelled).toBe(true)
  expect(result.movedIds).toEqual([])
  expect(confirm).not.toHaveBeenCalled()
  expect(trash).not.toHaveBeenCalled()
})

it('returns only actually moved IDs when cancellation stops a larger selected batch', async () => {
  const a = await add('a.wav'),
    b = await add('b.wav')
  await add('keeper.wav')
  await finder.start()
  trash.mockImplementationOnce(async (path) => {
    await rename(path, join(root, 'trash', basename(path)))
    finder.cancelTrash()
  })
  const result = await finder.trash(request([a, b]), async () => true)
  expect(result.movedIds).toEqual([a])
  expect(result.moved).toBe(1)
  expect(await readFile(join(catalog.source.folder, 'b.wav'))).toEqual(wave())
  expect(trash).toHaveBeenCalledOnce()
})

it('accepts a 16,000-entry review selection while retaining a bounded backend limit and native verification', async () => {
  await add('a.wav')
  await add('b.wav')
  await finder.start()
  const confirm = vi.fn(async () => true)
  const result = await finder.trash(
    request(Array.from({ length: 16000 }, (_, index) => index + 10000)),
    confirm
  )
  expect(result.failed.join()).toContain('no longer a verified duplicate')
  expect(confirm).not.toHaveBeenCalled()
  expect(trash).not.toHaveBeenCalled()
  expect(() =>
    finder.trash(
      request(Array.from({ length: MAX_DUPLICATE_SELECTION + 1 }, (_, index) => index + 1)),
      confirm
    )
  ).toThrow('Invalid or expired')
})

it('never merges one-bit changes, different sample rates, durations, channel counts or channel order', async () => {
  const a = await add('original.wav', { bits: 32 }),
    changed = await add('last-bit.wav', { bits: 32, delta: 1 })
  expect((await audio(a)).key).not.toBe((await audio(changed)).key)
  for (const [name, options] of [
    ['rate.wav', { bits: 32, rate: 44100 }],
    ['short.wav', { bits: 32, frames: 239 }],
    ['stereo.wav', { bits: 32, channels: 2 }]
  ] as const) {
    const id = await add(name, options)
    expect((await audio(a)).key).not.toBe((await audio(id)).key)
  }
  expect(
    await identicalAudio(
      bin,
      await duplicateSource(catalog, a),
      await duplicateSource(catalog, changed),
      signal()
    )
  ).toBe(false)
  const swapped = wave({ bits: 32, channels: 2 }),
    start = swapped.length - 240 * 8
  for (let offset = start; offset < swapped.length; offset += 8) {
    const left = swapped.readInt32LE(offset),
      right = swapped.readInt32LE(offset + 4)
    swapped.writeInt32LE(right, offset)
    swapped.writeInt32LE(left, offset + 4)
  }
  const path = join(catalog.source.folder, 'swapped.wav')
  await writeFile(path, swapped)
  const id = await index(path)
  const stereo = Number(
    catalog.db.prepare("SELECT id FROM sounds WHERE filename='stereo.wav'").get()?.id
  )
  expect((await audio(id)).key).not.toBe((await audio(stereo)).key)
})

it('treats split sets as one logical sound and preserves low 32-bit PCM detail before joining', async () => {
  const l = await add('split.L.wav', { bits: 32 }),
    r = await add('split.R.wav', { bits: 32, channel: 1 })
  const split = await splitAudioSource(join(catalog.source.folder, 'split.L.wav'))
  expect(split).toBeDefined()
  reconcileSplitSources(catalog.db, [split!])
  const interleaved = await add('interleaved.wav', { bits: 32, channels: 2 })
  expect((await audio(l)).key).toBe((await audio(interleaved)).key)
  await finder.start()
  const group = finder.groups().groups[0]
  expect(group.count).toBe(2)
  expect(
    (await finder.members(group.key)).members.find((member) => member.row.id === l)?.paths
  ).toHaveLength(2)
  expect(() => finder.groups(-1)).toThrow('Invalid')
  expect(() => finder.groups(0, 100000)).toThrow('Invalid')
  expect(finder.groups(0, 100).groups).toHaveLength(1)
  expect(() => finder.groups(0, 101)).toThrow('Invalid')
  expect((await finder.trash(request([l]), async () => true)).moved).toBe(2)
  expect(catalog.db.prepare('SELECT id FROM sounds WHERE id=?').get(r)).toBeUndefined()
  expect(await readFile(join(catalog.source.folder, 'interleaved.wav'))).toEqual(
    wave({ bits: 32, channels: 2 })
  )
})

it('rejects selecting all copies on the backend, before confirmation or any filesystem action', async () => {
  const a = await add('a.wav'),
    b = await add('b.wav'),
    c = await add('c.wav')
  await finder.start()
  const confirm = vi.fn(async () => true),
    result = await finder.trash(request([a, b, c]), confirm)
  expect(result.failed.join()).toContain('At least one')
  expect(confirm).not.toHaveBeenCalled()
  expect(trash).not.toHaveBeenCalled()
})

it('cancels without moving audio or changing the catalog', async () => {
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  const before = catalog.db.prepare('SELECT * FROM sounds').all()
  expect((await finder.trash(request([a]), async () => false)).cancelled).toBe(true)
  expect(trash).not.toHaveBeenCalled()
  expect(catalog.db.prepare('SELECT * FROM sounds').all()).toEqual(before)
})

it('moves only selected copies and reconciles library search, waveform caches and similarity signatures', async () => {
  const a = await add('a.wav'),
    b = await add('b.wav'),
    keeper = await add('keeper.wav')
  await finder.start()
  catalog.db.prepare('UPDATE sounds SET popularity=33,sync_point_sample=2 WHERE id=?').run(keeper)
  const signatures = openSimilarityIndex(join(root, 'similarity.sqlite')),
    vector = new Float32Array(512)
  vector[0] = 1
  for (const id of [a, b, keeper]) {
    const source = await duplicateSource(catalog, id)
    saveSignature(signatures, {
      id,
      path: id === a ? source.path + '.previous-name' : source.path,
      stamp: await audioSourceVersion(source.path),
      fingerprint: String(id),
      vector
    })
  }
  signatures.close()
  const keys = peaks.duplicateWaveformKeys([(await duplicateSource(catalog, a)).path])
  await mkdir(join(cache.root, 'cache', 'prepared-peaks'), { recursive: true })
  for (const key of keys)
    await writeFile(join(cache.root, 'cache', 'prepared-peaks', key + '.bin'), 'cached waveform')
  expect((await finder.trash(request([a, b]), async () => true)).moved).toBe(2)
  expect(searchSounds(catalog.db, { query: '' }).map((row) => row.id)).toEqual([keeper])
  const kept = getSoundByPath(catalog.db, join(catalog.source.folder, 'keeper.wav'))!
  expect(kept.popularity).toBe(33)
  expect(kept.syncPoint?.sample).toBe(2)
  const remaining = openSimilarityIndex(join(root, 'similarity.sqlite'))
  expect(remaining.prepare('SELECT id FROM signatures').all()).toEqual([{ id: keeper }])
  remaining.close()
  for (const key of keys)
    await expect(
      lstat(join(cache.root, 'cache', 'prepared-peaks', key + '.bin'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  expect(catalog.db.prepare('SELECT * FROM duplicate_trash').all()).toEqual([])
})

it.each(['selected', 'keeper'])(
  'revalidates after confirmation if the %s file changes',
  async (changed) => {
    const a = await add('a.wav')
    await add('b.wav')
    await finder.start()
    const result = await finder.trash(request([a]), async () => {
      await writeFile(
        join(catalog.source.folder, changed === 'selected' ? 'a.wav' : 'b.wav'),
        wave({ delta: 1 })
      )
      return true
    })
    expect(result.failed.length).toBe(1)
    expect(trash).not.toHaveBeenCalled()
  }
)

it('stops if the retained copy disappears during confirmation', async () => {
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  const result = await finder.trash(request([a]), async () => {
    await rename(join(catalog.source.folder, 'b.wav'), join(root, 'user-moved.wav'))
    return true
  })
  expect(result.failed.length).toBe(1)
  expect(trash).not.toHaveBeenCalled()
  expect(await readFile(join(catalog.source.folder, 'a.wav'))).toEqual(wave())
})

it('compares full bytes before Trash even if a cached digest is corrupted', async () => {
  const a = await add('a.wav'),
    b = await add('b.wav', { delta: 1 })
  await finder.start()
  catalog.db
    .prepare(
      'UPDATE duplicate_index.duplicate_audio SET key=(SELECT key FROM duplicate_index.duplicate_audio WHERE id=?) WHERE id=?'
    )
    .run(a, b)
  const result = await finder.trash(request([a]), async () => true)
  expect(result.failed.join()).toContain('differs')
  expect(trash).not.toHaveBeenCalled()
  expect(await readFile(join(catalog.source.folder, 'a.wav'))).toEqual(wave())
})

it('stops the remaining batch if a retained copy changes after the first successful move', async () => {
  const a = await add('a.wav'),
    b = await add('b.wav')
  await add('keeper.wav')
  await finder.start()
  trash.mockImplementationOnce(async (path) => {
    await rename(path, join(root, 'trash', basename(path)))
    await writeFile(join(catalog.source.folder, 'keeper.wav'), wave({ delta: 1 }))
  })
  const result = await finder.trash(request([a, b]), async () => true)
  expect(result.moved).toBe(1)
  expect(result.failed.length).toBe(1)
  expect(trash).toHaveBeenCalledOnce()
  expect(await readFile(join(catalog.source.folder, 'b.wav'))).toEqual(wave())
})

it('excludes non-finite floating point audio from verified duplicates', async () => {
  const bytes = wave({ bits: 32 })
  bytes.writeUInt16LE(3, 20)
  bytes.writeUInt32LE(0x7fc00000, bytes.length - 4)
  const path = join(catalog.source.folder, 'nan.wav')
  await writeFile(path, bytes)
  const id = await index(path)
  await expect(audio(id)).rejects.toThrow('Non-finite')
  await finder.start()
  expect(finder.status().scan?.failed).toBe(1)
  expect(finder.groups().groups).toHaveLength(0)
})

it('handles a failed split move without touching its complete retained copy', async () => {
  const l = await add('split.L.wav')
  await add('split.R.wav', { channel: 1 })
  reconcileSplitSources(catalog.db, [
    (await splitAudioSource(join(catalog.source.folder, 'split.L.wav')))!
  ])
  const keeper = await add('keeper.wav', { channels: 2 })
  await finder.start()
  trash.mockRejectedValueOnce(new Error('Trash is unavailable'))
  let result = await finder.trash(request([l]), async () => true)
  expect(result.moved).toBe(0)
  expect(catalog.db.prepare('SELECT missing FROM sounds WHERE id=?').get(l)?.missing).toBe(0)
  trash
    .mockImplementationOnce(async (path) => {
      await rename(path, join(root, 'trash', basename(path)))
    })
    .mockRejectedValueOnce(new Error('Second channel failed'))
  result = await finder.trash(request([l]), async () => true)
  expect(result.moved).toBe(1)
  expect(result.failed.join()).toContain('Second channel')
  expect(catalog.db.prepare('SELECT missing FROM sounds WHERE id=?').get(l)?.missing).toBe(1)
  expect(getSoundByPath(catalog.db, join(catalog.source.folder, 'keeper.wav'))?.id).toBe(keeper)
  expect(await readFile(join(catalog.source.folder, 'keeper.wav'))).toEqual(wave({ channels: 2 }))
})

it('retains a reconciliation journal after a cache failure, then recovers without moving more audio', async () => {
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  const forget = vi.spyOn(peaks, 'forgetDuplicateWaveforms').mockImplementationOnce(() => {
    throw new Error('Cache unavailable')
  })
  const result = await finder.trash(request([a]), async () => true)
  expect(result.failed.join()).toContain('Cache unavailable')
  expect(catalog.db.prepare('SELECT count(*) AS n FROM duplicate_trash').get()?.n).toBe(1)
  forget.mockRestore()
  await finder.close()
  finder = createFinder()
  await finder.recover()
  expect(catalog.db.prepare('SELECT count(*) AS n FROM duplicate_trash').get()?.n).toBe(0)
  expect(trash).toHaveBeenCalledOnce()
  expect(searchSounds(catalog.db, { query: '' })).toHaveLength(1)
})

it('stops and resumes its durable scan without discarding completed comparisons', async () => {
  await add('a.wav')
  await add('b.wav')
  await add('c.wav')
  await finder.close()
  let stopping: Promise<void> | undefined
  finder = createFinder((status) => {
    if (status.phase === 'scan' && status.scan?.done === 1 && !stopping) stopping = finder.stop()
  })
  await finder.start()
  await stopping
  expect(finder.status().scan?.done).toBe(1)
  await finder.close()
  finder = createFinder()
  expect(finder.status().scan?.done).toBe(1)
  await finder.start()
  expect(finder.status().scan?.done).toBe(3)
  expect(finder.groups().groups[0].count).toBe(3)
  await finder.start()
  expect(finder.status().scan?.reused).toBe(3)
})

it('rejects invalid selection sessions and ignores an unreadable or empty audio file', async () => {
  await add('a.wav')
  await add('b.wav')
  await add('empty.wav', { frames: 0 })
  await finder.start()
  expect(finder.status().scan?.failed).toBe(1)
  expect(() => finder.trash({ session: 'stale', ids: [1] }, async () => true)).toThrow('expired')
  expect(() => finder.trash(request([1, 1]), async () => true)).toThrow('Invalid')
  expect(() => finder.trash(request([]), async () => true)).toThrow('Invalid')
})

it('rejects indexed audio outside the active library root', async () => {
  const path = join(root, 'outside.wav')
  await writeFile(path, wave())
  const id = await index(path)
  await expect(duplicateSource(catalog, id)).rejects.toThrow('inside this library')
  expect(trash).not.toHaveBeenCalled()
  expect(await readFile(path)).toEqual(wave())
})

it('refuses ambiguous or incomplete split-channel files instead of trashing them as standalone mono copies', async () => {
  const incomplete = await add('missing-right.L.wav')
  await add('normal.wav')
  await finder.start()
  expect(finder.status().scan?.failed).toBe(1)
  expect(finder.groups().groups).toHaveLength(0)
  const result = await finder.trash(request([incomplete]), async () => true)
  expect(result.failed.length).toBe(1)
  expect(trash).not.toHaveBeenCalled()
})

it('aborts an open confirmation on shutdown without moving audio', async () => {
  const a = await add('a.wav')
  await add('b.wav')
  await finder.start()
  const confirm = vi.fn(
    (_plan, abort: AbortSignal) =>
      new Promise<boolean>((resolve) => {
        abort.addEventListener('abort', () => resolve(false), { once: true })
      })
  )
  const moving = finder.trash(request([a]), confirm)
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
  await finder.close()
  expect((await moving).cancelled).toBe(true)
  expect(trash).not.toHaveBeenCalled()
})

it('keeps scan-cache and checkpoint writes outside the searchable catalog database', async () => {
  await add('a.wav')
  await add('b.wav')
  const reader = new DatabaseSync(catalog.filename, { readOnly: true })
  try {
    const version = reader.prepare('PRAGMA data_version').get()?.data_version
    await finder.start()
    expect(reader.prepare('PRAGMA data_version').get()?.data_version).toBe(version)
    expect(finder.groups().groups[0].count).toBe(2)
  } finally {
    reader.close()
  }
})

it('finishes an in-flight split set on shutdown, then stops before the next selected sound', async () => {
  const l = await add('split.L.wav')
  await add('split.R.wav', { channel: 1 })
  reconcileSplitSources(catalog.db, [
    (await splitAudioSource(join(catalog.source.folder, 'split.L.wav')))!
  ])
  const other = await add('other.wav', { channels: 2 })
  await add('keeper.wav', { channels: 2 })
  await finder.start()
  let closing: Promise<void> | undefined
  trash.mockImplementationOnce(async (path) => {
    await rename(path, join(root, 'trash', basename(path)))
    closing = finder.close()
  })
  const result = await finder.trash(request([l, other]), async () => true)
  await closing
  expect(result.moved).toBe(2)
  expect(trash).toHaveBeenCalledTimes(2)
  expect(await readFile(join(catalog.source.folder, 'other.wav'))).toEqual(wave({ channels: 2 }))
  expect(await readFile(join(catalog.source.folder, 'keeper.wav'))).toEqual(wave({ channels: 2 }))
  expect(catalog.db.prepare('SELECT * FROM duplicate_trash').all()).toHaveLength(0)
})
