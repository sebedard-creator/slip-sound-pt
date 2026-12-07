import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { OpenCatalog } from './catalogs'
import type { WaveformPreparationStatus } from '../shared/waveform'

vi.mock('./peaks', () => ({ prepareWaveform: vi.fn() }))
vi.mock('./indexer', () => ({ catalogOnline: vi.fn() }))
import { prepareWaveform } from './peaks'
import { catalogOnline } from './indexer'
import { WaveformPreparation } from './waveformPreparation'

const databases: DatabaseSync[] = [], folders: string[] = [], jobs: WaveformPreparation[] = []
beforeEach(() => {
  vi.mocked(catalogOnline).mockReset().mockResolvedValue(true)
  vi.mocked(prepareWaveform).mockReset().mockResolvedValue('generated')
})
afterEach(async () => {
  for (const job of jobs.splice(0)) await job.stop()
  for (const db of databases.splice(0)) if (db.isOpen) db.close()
  for (const folder of folders.splice(0)) {
    expect(dirname(folder)).toBe(tmpdir()); expect(basename(folder)).toMatch(/^slip-waveform-preparation-/)
    await rm(folder, { recursive: true, force: true })
  }
})
async function catalog(): Promise<OpenCatalog> {
  const folder = await mkdtemp(join(tmpdir(), 'slip-waveform-preparation-')); folders.push(folder)
  const filename = join(folder, 'catalog.sqlite'), db = new DatabaseSync(filename); databases.push(db)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE sounds(id INTEGER PRIMARY KEY,path TEXT,missing INTEGER DEFAULT 0);
    CREATE TABLE sound_members(path TEXT PRIMARY KEY);
    INSERT INTO sounds VALUES(1,'one.wav',0),(2,'two.wav',0),(3,'missing.wav',1),(4,'split.R.wav',0),(5,'five.wav',0);
    INSERT INTO sound_members VALUES('split.R.wav')`)
  return { db, filename, source: { folder, identity: 'drive-1', openedAt: 1 } }
}
function job(source: OpenCatalog, notify: (status: WaveformPreparationStatus) => void = () => {}): WaveformPreparation {
  const value = new WaveformPreparation(source, notify); jobs.push(value); return value
}

it('stops the active file, resumes after restart and updates new/changed files using the persistent cache', async () => {
  const source = await catalog(), cached = new Set<string>(), seen: string[] = []
  let started!: () => void
  const secondFile = new Promise<void>(resolve => { started = resolve })
  vi.mocked(prepareWaveform).mockImplementation(async (path, signal) => {
    seen.push(path)
    if (path === 'two.wav') {
      started()
      await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    cached.add(path); return 'generated'
  })
  const first = job(source), task = first.start()
  await secondFile
  expect(first.status()).toMatchObject({ phase: 'running', currentFile: 'two.wav', scan: { done: 1, total: 3 } })
  await expect(first.start()).rejects.toThrow('already running')
  await first.stop(); await task
  expect(first.status()).toMatchObject({ phase: 'idle', scan: { cursor: 1, done: 1, complete: false } })
  source.db.close()
  const db = new DatabaseSync(source.filename); databases.push(db)
  db.exec("INSERT INTO sounds VALUES(6,'new.wav',0)")
  const resumed = job({ ...source, db })
  expect(resumed.status().scan?.done).toBe(1)
  vi.mocked(prepareWaveform).mockImplementation(async path => {
    seen.push(path)
    if (cached.has(path)) return 'reused'
    cached.add(path); return 'generated'
  })
  await resumed.start()
  expect(seen).toEqual(['one.wav', 'two.wav', 'two.wav', 'five.wav'])
  expect(resumed.status().scan).toMatchObject({ done: 3, total: 3, reused: 0, failed: 0, complete: true })
  cached.delete('one.wav') // A changed source gets a new cache key in peaks.ts.
  seen.length = 0
  await resumed.start()
  expect(seen).toEqual(['one.wav', 'two.wav', 'five.wav', 'new.wav'])
  expect(resumed.status().scan).toMatchObject({ done: 4, total: 4, reused: 2, failed: 0, complete: true })
})

it('reports reused/failed/generated files and stops on storage errors without checkpointing that file', async () => {
  const source = await catalog(), events: WaveformPreparationStatus[] = []
  vi.mocked(prepareWaveform).mockImplementation(async path => {
    if (path === 'one.wav') return 'reused'
    if (path === 'two.wav') throw new Error('Invalid audio')
    throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' })
  })
  const prep = job(source, status => events.push(status))
  await expect(prep.start()).rejects.toThrow('Disk full')
  expect(prep.status()).toMatchObject({ phase: 'idle', scan: { done: 2, total: 3, reused: 1, failed: 1, cursor: 2, complete: false } })
  expect(prep.status().scan?.lastError).toContain('two.wav: Invalid audio')
  vi.mocked(prepareWaveform).mockResolvedValue('generated')
  const result = await prep.start()
  expect(result.scan).toMatchObject({ done: 3, reused: 1, failed: 1, complete: true })
  expect(result.scan!.done - result.scan!.reused - result.scan!.failed).toBe(1)
  expect(events.at(-1)).toEqual(result)
  await prep.start()
  expect(prep.status().scan).toMatchObject({ done: 3, reused: 0, failed: 0, complete: true })
  expect(prep.status().scan?.lastError).toBeUndefined()
})

it('retains saved progress while offline and starts a new scope after relocation', async () => {
  const source = await catalog(), prep = job(source)
  await prep.start()
  vi.mocked(catalogOnline).mockResolvedValue(false)
  await expect(prep.start()).rejects.toThrow('Connect the library drive')
  expect(prep.status().scan).toMatchObject({ done: 3, complete: true })
  vi.mocked(catalogOnline).mockResolvedValue(true)
  const relocated = job({ ...source, source: { ...source.source, folder: source.source.folder + '-moved' } })
  expect(relocated.status().scan).toBeUndefined()
  await relocated.start()
  expect(relocated.status().scan?.done).toBe(3)
})

it('publishes the current long file without flooding events and can stop before the first checkpoint', async () => {
  const source = await catalog(), events: WaveformPreparationStatus[] = []
  let entered!: () => void
  const working = new Promise<void>(resolve => { entered = resolve })
  vi.mocked(prepareWaveform).mockImplementation(async (_path, signal) => {
    entered()
    await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    return 'generated'
  })
  const prep = job(source, status => events.push(status)), task = prep.start()
  await working
  await vi.waitFor(() => expect(events.some(event => event.currentFile === 'one.wav')).toBe(true))
  expect(events.length).toBeLessThan(5)
  await prep.stop(); await task
  expect(prep.status()).toMatchObject({ phase: 'idle', scan: { done: 0, cursor: 0, total: 3, complete: false } })
  expect(prep.status().currentFile).toBeUndefined()
})
