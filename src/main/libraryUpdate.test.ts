import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, rm, unlink, opendir, realpath } from 'node:fs/promises'
import type { Dir } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { openDatabase, getSoundByPath, setCategory } from './db'
import { LibraryUpdate, reindexFolder, sourceIdentity } from './indexer'
import { readCatalogMedia } from './mediaMetadata'

vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, opendir: vi.fn(fs.opendir) }
})
vi.mock('./mediaMetadata', async original => {
  const media = await original<typeof import('./mediaMetadata')>()
  return { ...media, readCatalogMedia: vi.fn(media.readCatalogMedia) }
})

const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
const media = await vi.importActual<typeof import('./mediaMetadata')>('./mediaMetadata')
let folder: string, root: string, db: ReturnType<typeof openDatabase>, catalogPath: string
const jobs: LibraryUpdate[] = []
beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'slip-library-update-')))
  root = join(folder, 'media'); await fs.mkdir(root)
  catalogPath = join(folder, 'catalog.sqlite'); db = openDatabase(root, catalogPath)
  vi.mocked(opendir).mockReset().mockImplementation(fs.opendir)
  vi.mocked(readCatalogMedia).mockReset().mockImplementation(media.readCatalogMedia)
})
afterEach(async () => {
  for (const job of jobs.splice(0)) await job.stop()
  if (db.isOpen) db.close()
  expect(dirname(folder)).toBe(await realpath(tmpdir())); expect(basename(folder)).toMatch(/^slip-library-update-/)
  await rm(folder, { recursive: true, force: true })
})
function wave(frames = 2): Buffer {
  const bytes = Buffer.alloc(44 + frames * 2)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40)
  return bytes
}
async function files(count: number): Promise<string[]> {
  const paths = Array.from({ length: count }, (_, id) => join(root, `${String(id).padStart(4, '0')}.wav`))
  await Promise.all(paths.map(path => writeFile(path, wave())))
  return paths
}
function job(notify: ConstructorParameters<typeof LibraryUpdate>[3] = () => {}): LibraryUpdate {
  const value = new LibraryUpdate(db, root, undefined, notify); jobs.push(value); return value
}

it('resumes metadata work after restart without repeating completed files or losing IDs, Popularity and edits', async () => {
  const paths = await files(5)
  await reindexFolder(db, root)
  const original = getSoundByPath(db, paths[0])!
  db.prepare('UPDATE sounds SET popularity=37 WHERE path=?').run(paths[0])
  setCategory(db, paths[0], 'Manual category', null)
  await writeFile(paths[0], wave(8)); await unlink(paths[4])
  const added = join(root, 'added.wav'); await writeFile(added, wave())
  let entered!: () => void, release!: () => void
  const reading = new Promise<void>(resolve => { entered = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  vi.mocked(readCatalogMedia).mockImplementation(async (...args) => {
    entered(); await resume; return media.readCatalogMedia(...args)
  })
  const prep = job(), task = prep.start(); await reading
  await expect(prep.start()).rejects.toThrow('already running')
  const stopping = prep.stop(); release(); await stopping; await task
  expect(prep.status().progress).toMatchObject({ stage: 'index', done: 1, updated: 1, total: 5 })
  expect(getSoundByPath(db, paths[4])?.missing).toBe(false)
  db.close(); db = openDatabase(root, catalogPath)
  const extra = join(root, 'later.wav'); await writeFile(extra, wave())
  vi.mocked(readCatalogMedia).mockClear().mockImplementation(media.readCatalogMedia)
  const restarted = job()
  expect(restarted.status().progress?.done).toBe(1)
  await restarted.start()
  expect(vi.mocked(readCatalogMedia).mock.calls.map(args => args[0])).toEqual([added])
  expect(restarted.status().progress).toMatchObject({ stage: 'complete', total: 5, done: 5, updated: 1, added: 1, unchanged: 3, failed: 0 })
  expect(getSoundByPath(db, paths[0])).toMatchObject({ id: original.id, popularity: 37, category: 'Manual category', category_manual: true })
  expect(getSoundByPath(db, paths[4])?.missing).toBe(true)
  expect(getSoundByPath(db, extra)).toBeNull()
  await restarted.start()
  expect(restarted.status().progress).toMatchObject({ total: 6, done: 6, added: 1, updated: 0, unchanged: 5 })
  expect(db.prepare('SELECT count(*) AS n FROM library_update_files').get()?.n).toBe(0)
})

it('resumes discovery of an unfinished large directory without duplicating its persisted file queue', async () => {
  await files(270)
  let reached!: () => void, release!: () => void
  const waiting = new Promise<void>(resolve => { reached = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  vi.mocked(opendir).mockImplementation(async (...args) => {
    const handle = await fs.opendir(...args)
    return { async *[Symbol.asyncIterator]() {
      let count = 0
      for await (const entry of handle) {
        yield entry
        if (++count === 255) { reached(); await resume }
      }
    } } as unknown as Dir
  })
  const prep = job(), task = prep.start(); await waiting
  const stopping = prep.stop(); release(); await stopping; await task
  expect(prep.status().progress).toMatchObject({ stage: 'discover', total: 255, done: 0, foldersDone: 0, foldersRemaining: 1 })
  expect(readCatalogMedia).not.toHaveBeenCalled()
  db.close(); db = openDatabase(root, catalogPath)
  vi.mocked(opendir).mockImplementation(fs.opendir)
  const restarted = job(); await restarted.start()
  expect(restarted.status().progress).toMatchObject({ stage: 'complete', total: 270, done: 270, added: 270, foldersDone: 1, foldersRemaining: 0 })
  expect(db.prepare('SELECT count(*) AS n FROM sounds').get()?.n).toBe(270)
})

it('commits catalog rows, pending files and counters atomically if a checkpoint write fails', async () => {
  const paths = await files(3)
  const prep = job()
  db.exec(`CREATE TRIGGER fail_checkpoint BEFORE INSERT ON settings
    WHEN new.key='library-update' AND json_extract(new.value,'$.done')>0
    BEGIN SELECT RAISE(ABORT,'Checkpoint unavailable'); END`)
  await expect(prep.start()).rejects.toThrow('Checkpoint unavailable')
  expect(db.prepare('SELECT count(*) AS n FROM sounds').get()?.n).toBe(0)
  expect(db.prepare('SELECT count(*) AS n FROM library_update_files').get()?.n).toBe(3)
  expect(prep.status().progress?.done).toBe(0)
  db.exec('DROP TRIGGER fail_checkpoint')
  const resumed = job(); await resumed.start()
  expect(resumed.result()).toMatchObject({ complete: true, fileCount: 3, errors: 0 })
  expect(getSoundByPath(db, paths[0])).not.toBeNull()
})

it('retains unavailable entries after file errors, reports them and retries them in the next full pass', async () => {
  const paths = await files(3); await reindexFolder(db, root); await unlink(paths[2])
  await writeFile(paths[0], wave(10))
  vi.mocked(readCatalogMedia).mockRejectedValue(new Error('Unreadable metadata'))
  const prep = job(); await prep.start()
  expect(prep.status().progress).toMatchObject({ stage: 'complete', done: 2, failed: 1, unchanged: 1 })
  expect(prep.status().progress?.lastError).toContain('Unreadable metadata')
  expect(getSoundByPath(db, paths[2])?.missing).toBe(false)
  vi.mocked(readCatalogMedia).mockImplementation(media.readCatalogMedia)
  await prep.start()
  expect(prep.result()).toMatchObject({ complete: true, errors: 0 })
  expect(getSoundByPath(db, paths[2])?.missing).toBe(true)
})

it('can stop finalization before marking absent media, then resume that phase', async () => {
  const paths = await files(2); await reindexFolder(db, root); await unlink(paths[1])
  let requested = false
  const prep = job(status => { if (status.phase === 'finalizing' && !requested) { requested = true; void prep.stop() } })
  await prep.start()
  expect(prep.status().progress?.stage).toBe('finalize')
  expect(getSoundByPath(db, paths[1])?.missing).toBe(false)
  await prep.start()
  expect(getSoundByPath(db, paths[1])?.missing).toBe(true)
})

it('refuses a different drive or corrupt checkpoint without clearing the saved index', async () => {
  await files(1); await reindexFolder(db, root)
  const identity = await sourceIdentity(root)
  const wrong = new LibraryUpdate(db, root, identity.key + '-wrong'); jobs.push(wrong)
  await expect(wrong.start()).rejects.toThrow('identity changed')
  expect(db.prepare('SELECT count(*) AS n FROM sounds').get()?.n).toBe(1)
  db.prepare('UPDATE settings SET value=? WHERE key=?').run('{broken', 'library-update')
  expect(() => job()).toThrow('retained')
  expect(db.prepare('SELECT value FROM settings WHERE key=?').get('library-update')?.value).toBe('{broken')
})

it('can cancel before the first saved checkpoint without reporting a fictitious scan error', async () => {
  let requested = false
  const prep = job(status => {
    if (status.phase === 'discovering' && !status.progress && !requested) { requested = true; void prep.stop() }
  })
  await prep.start()
  expect(prep.result()).toMatchObject({ stopped: true, complete: false, errors: 0, fileCount: 0 })
  expect(prep.status().phase).toBe('idle')
})
