import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import {
  access,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { OpenCatalog } from './catalogs'
import {
  getSoundByPath,
  getSoundStates,
  renameCatalogMetadataPaths,
  updateEmbeddedMetadata,
  type SoundState
} from './db'
import { filenameStem, metadataTargetNames } from '../shared/batchMetadata'
import { audioFileKey, audioSourceVersion, splitAudioSource } from './audioSource'
import { readCatalogMedia } from './mediaMetadata'
import { sameSourceIdentity, sourceIdentity } from './indexer'
import { copyMetadataFile, writeWaveMetadata } from './waveMetadataWriter'
import {
  METADATA_FIELDS,
  editableMetadata,
  validateMetadataEdits,
  type MetadataSnapshot,
  type MetadataSaveRequest
} from '../shared/metadataEditing'

interface Journal {
  schema: 1
  id: string
  catalog: string
  folder: string
  identity: string
  state: 'staging' | 'prepared' | 'committed' | 'restored'
  files: {
    name: string
    before: string
    after: string
    target?: string
    alias?: boolean
    published?: boolean
    soundId?: number
  }[]
  metadataChanged?: boolean
  states: (Omit<SoundState, 'path'> & { name: string })[]
}
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

async function stamp(path: string): Promise<string> {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error('Metadata editing requires regular audio files.')
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

async function digest(path: string): Promise<string> {
  if (!(await lstat(path)).isFile()) throw new Error('Recovery media must be regular files.')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const directory = await open(path, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

async function journalDirectory(storage: string): Promise<string> {
  await mkdir(storage, { recursive: true, mode: 0o700 })
  if (!(await lstat(storage)).isDirectory()) throw new Error('Invalid metadata recovery directory.')
  return realpath(storage)
}

async function persist(storage: string, journal: Journal): Promise<void> {
  const temporary = join(storage, journal.id + '.' + randomUUID() + '.tmp')
  try {
    const data = JSON.stringify(journal)
    if (Buffer.byteLength(data) > 1024 * 1024)
      throw new Error('Metadata recovery information is too large.')
    await writeFile(temporary, data, { flag: 'wx', flush: true, mode: 0o600 })
    await rename(temporary, join(storage, journal.id + '.json'))
    await syncDirectory(storage)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

function inside(root: string, path: string): boolean {
  const value = relative(root, path)
  return value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value)
}

async function authorize(catalog: OpenCatalog, path: string): Promise<string[]> {
  const sound =
    typeof path === 'string' && isAbsolute(path) ? getSoundByPath(catalog.db, path) : null
  if (!sound) throw new Error('Choose a file from the active local library.')
  const root = await realpath(catalog.source.folder)
  if (!sameSourceIdentity((await sourceIdentity(root)).key, catalog.source.identity))
    throw new Error('The library drive changed. Reconnect the library first.')
  if (!inside(root, await realpath(path)))
    throw new Error('Choose a file inside this local library.')
  await stamp(path)
  const group = await splitAudioSource(path)
  const indexedGroup = catalog.db
    .prepare(
      `SELECT 1 +
    (SELECT count(*) FROM sound_members WHERE primary_path=?) AS channels
    FROM sound_groups WHERE primary_path=?`
    )
    .get(sound.path, sound.path)
  if (indexedGroup && (!group || group.channels !== Number(indexedGroup.channels)))
    throw new Error(
      'This split source is incomplete or changed. Reindex the library before editing it.'
    )
  const paths = group?.paths ?? [path]
  if (
    group &&
    !catalog.db.prepare('SELECT 1 FROM sound_groups WHERE primary_path=?').get(group.primary)
  )
    throw new Error('Reindex this library before editing a split sound.')
  for (const member of paths) {
    if (
      !['.wav', '.bwf'].includes(extname(member).toLowerCase()) ||
      !inside(root, await realpath(member)) ||
      !catalog.db.prepare('SELECT 1 FROM sounds WHERE path=?').get(member)
    )
      throw new Error('Metadata editing supports indexed WAV/BWF files inside this library.')
    await stamp(member)
  }
  return paths
}

async function refresh(
  catalog: OpenCatalog,
  paths: string[],
  priorStates?: SoundState[]
): Promise<void> {
  const rows: Parameters<typeof updateEmbeddedMetadata>[1] = []
  for (const path of paths) {
    const info = await lstat(path, { bigint: true })
    const { metadata } = await readCatalogMedia(path, Number(info.size))
    rows.push({
      path,
      metadata,
      filesize: Number(info.size),
      mtime: Number(info.mtimeMs),
      fileKey: audioFileKey(info)
    })
  }
  const group = await splitAudioSource(paths[0])
  if (paths.length > 1 && (!group || group.paths.length !== paths.length))
    throw new Error('The split channel layout changed during metadata editing.')
  updateEmbeddedMetadata(catalog.db, rows, group, priorStates)
}

async function existingFile(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function metadataRenameTargets(
  catalog: OpenCatalog,
  snapshot: MetadataSnapshot,
  stem: string
): Promise<{ path: string; target: string; alias: boolean; id: number }[]> {
  const names = metadataTargetNames(snapshot.filename, snapshot.members, stem)
  const targets = [] as { path: string; target: string; alias: boolean; id: number }[]
  for (const [index, path] of snapshot.members.entries()) {
    const target = join(dirname(path), names[index])
    const id = Number(catalog.db.prepare('SELECT id FROM sounds WHERE path=?').get(path)?.id)
    if (!Number.isSafeInteger(id)) throw new Error('A source file is no longer in the catalog.')
    let alias = false
    if (path !== target) {
      const stored = catalog.db.prepare('SELECT id FROM sounds WHERE path=?').get(target)
      if (stored && stored.id !== id)
        throw new Error(`A catalog entry already uses ${names[index]}.`)
      const occupied = await existingFile(target)
      if (occupied) {
        alias =
          occupied.isFile() &&
          (await realpath(target)).normalize('NFC') === (await realpath(path)).normalize('NFC')
        if (!alias) throw new Error(`Filename already exists: ${names[index]}`)
      }
    }
    targets.push({ path, target, alias, id })
  }
  return targets
}

async function publishRenamedFile(source: string, target: string): Promise<void> {
  try {
    await link(source, target)
  } catch (error) {
    if (
      !['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EINVAL'].includes(
        (error as NodeJS.ErrnoException).code ?? ''
      )
    )
      throw error
    await copyMetadataFile(source, target)
  }
  const file = await open(target, 'r+')
  try {
    await file.sync()
  } finally {
    await file.close()
  }
}

async function finishJournal(
  catalog: OpenCatalog,
  storage: string,
  journal: Journal
): Promise<void> {
  const root = await realpath(catalog.source.folder)
  const directory = resolve(root, journal.folder)
  if (
    !ID.test(journal.id) ||
    journal.schema !== 1 ||
    !inside(root, directory) ||
    !['staging', 'prepared', 'committed', 'restored'].includes(journal.state) ||
    !Array.isArray(journal.files) ||
    (journal.state !== 'staging' && journal.files.length < 1) ||
    journal.files.length > 8 ||
    journal.files.some(
      (file) =>
        typeof file.name !== 'string' ||
        file.name !== basename(file.name) ||
        file.name.startsWith('.') ||
        /[\\/]/.test(file.name) ||
        !/^[a-f0-9]{64}$/.test(file.before) ||
        !/^[a-f0-9]{64}$/.test(file.after) ||
        (file.target !== undefined &&
          (file.target !== basename(file.target) ||
            /[\\/]/.test(file.target) ||
            file.target.startsWith('.') ||
            extname(file.target).toLowerCase() !== extname(file.name).toLowerCase())) ||
        (file.target !== undefined &&
          file.target !== file.name &&
          !Number.isSafeInteger(file.soundId))
    ) ||
    !Array.isArray(journal.states) ||
    journal.states.length > 8 ||
    (journal.state !== 'staging' && journal.states.length !== journal.files.length) ||
    journal.states.some(
      (state) =>
        typeof state.name !== 'string' ||
        state.name !== basename(state.name) ||
        /[\\/]/.test(state.name) ||
        state.name.startsWith('.') ||
        typeof state.category !== 'string' ||
        (state.subcategory !== null && typeof state.subcategory !== 'string') ||
        !Number.isFinite(state.confidence) ||
        typeof state.category_manual !== 'boolean' ||
        !Array.isArray(state.matched_terms) ||
        state.matched_terms.some((value) => typeof value !== 'string') ||
        (journal.state !== 'staging' && !journal.files.some((file) => file.name === state.name))
    ) ||
    !sameSourceIdentity((await sourceIdentity(directory)).key, journal.identity) ||
    !inside(root, await realpath(directory))
  )
    throw new Error('Invalid metadata recovery record.')
  const stage = join(directory, '.slip-metadata-' + journal.id)
  const stageInfo = await lstat(stage).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  })
  if (stageInfo && !stageInfo.isDirectory()) throw new Error('Invalid metadata recovery folder.')
  if (journal.state === 'staging') {
    // No original is replaced until the complete prepared journal is durable.
    await rm(stage, { recursive: true, force: true })
    await unlink(join(storage, journal.id + '.json'))
    await syncDirectory(storage)
    return
  }
  const paths = journal.files.map((file) => join(directory, file.name))
  const targets = journal.files.map((file) => join(directory, file.target ?? file.name))
  const mappings = journal.files
    .filter((file) => file.target && file.target !== file.name)
    .map((file) => ({
      id: file.soundId!,
      from: join(directory, file.name),
      to: join(directory, file.target!)
    }))
  const priorStates = journal.states.map(({ name, ...state }) => ({
    ...state,
    path: join(directory, name)
  }))
  for (const [index, path] of paths.entries()) {
    const entry = journal.files[index]
    const row = entry.soundId
      ? catalog.db.prepare('SELECT path FROM sounds WHERE id=?').get(entry.soundId)
      : catalog.db.prepare('SELECT path FROM sounds WHERE path=?').get(path)
    if (!row || (row.path !== path && row.path !== targets[index]))
      throw new Error('Recovery target is not in this library.')
    if (journal.state === 'committed') {
      if ((await digest(targets[index])) !== entry.after)
        throw new Error('A committed metadata edit no longer matches its recovery record.')
    } else {
      const old = await existingFile(path)
      if (old) {
        const actual = await digest(path)
        if (actual !== entry.before && actual !== entry.after)
          throw new Error(`The file changed outside SS. Recovery copies were retained: ${stage}`)
      }
      if (
        journal.state === 'prepared' &&
        entry.published &&
        targets[index] !== path &&
        (await existingFile(targets[index]))
      )
        if ((await digest(targets[index])) !== entry.after)
          throw new Error('A renamed file changed outside SS. Recovery copies were retained.')
    }
  }
  if (journal.state === 'prepared') {
    for (const entry of journal.files)
      if ((await digest(join(stage, 'before', entry.name))) !== entry.before)
        throw new Error('A metadata recovery copy could not be verified.')
    for (const [index, entry] of journal.files.entries()) {
      if (
        entry.published &&
        targets[index] !== paths[index] &&
        (await existingFile(targets[index]))
      )
        await unlink(targets[index])
    }
    for (const entry of journal.files) {
      const original = join(directory, entry.name)
      if ((await existingFile(original)) && (await digest(original)) === entry.before) continue
      const temporary = join(stage, 'restore-' + randomUUID())
      await copyMetadataFile(join(stage, 'before', entry.name), temporary)
      const restored = await open(temporary, 'r+')
      try {
        await restored.sync()
      } finally {
        await restored.close()
      }
      await rename(temporary, join(directory, entry.name))
    }
    await syncDirectory(directory)
    renameCatalogMetadataPaths(
      catalog.db,
      mappings.map((mapping) => ({ id: mapping.id, from: mapping.to, to: mapping.from }))
    )
    await refresh(catalog, paths, priorStates)
    journal.state = 'restored'
    await persist(storage, journal)
  } else if (journal.state === 'restored') {
    renameCatalogMetadataPaths(
      catalog.db,
      mappings.map((mapping) => ({ id: mapping.id, from: mapping.to, to: mapping.from }))
    )
  } else {
    renameCatalogMetadataPaths(catalog.db, mappings)
  }
  // The stage is an owned UUID child of the verified source directory. Audio
  // originals are never recursive cleanup targets; keep the journal until cleanup ends.
  await rm(stage, { recursive: true, force: true })
  // Removing staged hard links changes ctime. Record the final source stamp so
  // reindexing and saved Sync Points do not mistake our cleanup for an outside edit.
  const committed = journal.state === 'committed'
  const renamedStates = journal.states.map(({ name, ...state }) => ({
    ...state,
    path: join(directory, journal.files.find((file) => file.name === name)?.target ?? name)
  }))
  await refresh(catalog, committed ? targets : paths,
    committed ? journal.metadataChanged === false ? renamedStates : undefined : priorStates)
  await unlink(join(storage, journal.id + '.json'))
  await syncDirectory(storage)
}

export async function recoverMetadataEdits(catalog: OpenCatalog, storage: string): Promise<void> {
  const directory = await journalDirectory(storage)
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !ID.test(entry.name.replace(/\.json$/, '')) ||
      !entry.name.endsWith('.json')
    )
      continue
    const path = join(directory, entry.name)
    if ((await lstat(path)).size > 1024 * 1024) throw new Error('Invalid metadata recovery record.')
    const journal: Journal = JSON.parse(await readFile(path, 'utf8'))
    if (journal.catalog !== catalog.filename) continue
    if (entry.name !== journal.id + '.json')
      throw new Error('Invalid metadata recovery identifier.')
    await finishJournal(catalog, directory, journal)
  }
}

export async function readEditableMetadata(
  catalog: OpenCatalog,
  storage: string,
  path: string
): Promise<MetadataSnapshot> {
  await recoverMetadataEdits(catalog, storage)
  return readMetadataSnapshot(catalog, path)
}

export async function readMetadataSnapshot(
  catalog: OpenCatalog,
  path: string
): Promise<MetadataSnapshot> {
  const paths = await authorize(catalog, path)
  const version = await audioSourceVersion(path)
  const { metadata } = await readCatalogMedia(paths[0], Number((await lstat(paths[0])).size))
  if (version !== (await audioSourceVersion(path)))
    throw new Error('The file changed while reading metadata. Reopen the editor.')
  const filename =
    paths.length > 1 ? basename(paths[0]).replace(/\.L(?=\.(wav|bwf)$)/i, '') : basename(path)
  return {
    path,
    version,
    files: paths.length,
    filename,
    members: paths,
    fields: editableMetadata(metadata)
  }
}

export async function saveEditableMetadata(
  catalog: OpenCatalog,
  storage: string,
  request: MetadataSaveRequest
): Promise<NonNullable<ReturnType<typeof getSoundByPath>>> {
  const snapshot = await readEditableMetadata(catalog, storage, request?.path)
  const fields = validateMetadataEdits(request?.fields, snapshot.fields)
  if (typeof request.version !== 'string' || snapshot.version !== request.version)
    throw new Error(
      'The file changed since this editor was opened. Close and reopen it before saving.'
    )
  const changed = METADATA_FIELDS.filter((field) => fields[field] !== snapshot.fields[field])
  if (request.filenameStem !== undefined && typeof request.filenameStem !== 'string')
    throw new Error('Invalid Filename.')
  const stem = request.filenameStem ?? filenameStem(snapshot.filename)
  const renamed = stem !== filenameStem(snapshot.filename)
  if (!changed.length && !renamed) return getSoundByPath(catalog.db, request.path)!
  const paths = await authorize(catalog, request.path)
  const targets = await metadataRenameTargets(catalog, snapshot, stem)
  const stamps = await Promise.all(paths.map(stamp))
  const directory = dirname(paths[0])
  const id = randomUUID()
  const stage = join(directory, '.slip-metadata-' + id)
  const recovery = await journalDirectory(storage)
  const journal: Journal = {
    schema: 1,
    id,
    catalog: catalog.filename,
    folder: relative(catalog.source.folder, directory),
    identity: (await sourceIdentity(directory)).key,
    state: 'staging',
    files: [],
    states: getSoundStates(catalog.db, paths).map(({ path, ...state }) => ({
      ...state,
      name: basename(path)
    }))
  }
  let durable = false
  let stageOwned = false
  try {
    await mkdir(stage, { mode: 0o700 })
    stageOwned = true
    await mkdir(join(stage, 'before'))
    await mkdir(join(stage, 'after'))
    await mkdir(join(stage, 'original'))
    await persist(recovery, journal)
    durable = true
    for (const [index, path] of paths.entries()) {
      await access(path, constants.W_OK)
      if (((await lstat(path)).mode & 0o222) === 0) throw new Error('The audio file is read-only.')
      const name = basename(path)
      const before = join(stage, 'before', name)
      const after = join(stage, 'after', name)
      await copyMetadataFile(path, before)
      if ((await stamp(path)) !== stamps[index])
        throw new Error('The source changed during metadata preparation.')
      const original = editableMetadata(
        (await readCatalogMedia(before, (await lstat(before)).size)).metadata
      )
      for (const field of changed) original[field] = fields[field]
      await writeWaveMetadata(before, after, original)
      const backup = await open(before, 'r+')
      try {
        await backup.sync()
      } finally {
        await backup.close()
      }
      journal.files.push({
        name,
        before: await digest(before),
        after: await digest(after),
        target: basename(targets[index].target),
        alias: targets[index].alias,
        soundId: targets[index].id
      })
    }
    if (snapshot.version !== (await audioSourceVersion(request.path)))
      throw new Error('The source changed during metadata preparation.')
    await syncDirectory(join(stage, 'before'))
    await syncDirectory(join(stage, 'after'))
    await syncDirectory(stage)
    await syncDirectory(directory)
    journal.state = 'prepared'
    journal.metadataChanged = changed.length > 0
    await persist(recovery, journal)
    for (const [index, path] of paths.entries()) {
      if ((await stamp(path)) !== stamps[index])
        throw new Error('The source changed before metadata publication.')
      const target = targets[index]
      if (target.target === path) await rename(join(stage, 'after', basename(path)), path)
      else {
        if (target.alias) await rename(path, join(stage, 'original', basename(path)))
        await publishRenamedFile(join(stage, 'after', basename(path)), target.target)
        journal.files[index].published = true
        await persist(recovery, journal)
      }
    }
    for (const [index, path] of paths.entries()) {
      if (targets[index].target === path || targets[index].alias) continue
      if ((await stamp(path)) !== stamps[index])
        throw new Error('The source changed before rename completion.')
      await unlink(path)
    }
    await syncDirectory(directory)
    renameCatalogMetadataPaths(
      catalog.db,
      targets.map((target) => ({ id: target.id, from: target.path, to: target.target }))
    )
    const renamedStates = journal.states.map((state, index) => ({
      ...state,
      path: targets[index].target
    }))
    await refresh(
      catalog,
      targets.map((target) => target.target),
      changed.length ? undefined : renamedStates
    )
    journal.state = 'committed'
    await persist(recovery, journal)
  } catch (cause) {
    if (!durable)
      durable = await lstat(join(recovery, id + '.json'))
        .then((info) => info.isFile())
        .catch(() => false)
    if (durable) {
      try {
        await finishJournal(catalog, recovery, {
          ...journal,
          state: journal.state === 'staging' ? 'staging' : 'prepared'
        })
      } catch (recoveryError) {
        throw new AggregateError(
          [cause, recoveryError],
          `Metadata save failed. Recovery copies were retained: ${stage}`
        )
      }
    } else if (stageOwned) await rm(stage, { recursive: true, force: true })
    throw cause
  }
  // A cleanup failure must not report a committed edit as an unsuccessful Save.
  // Its committed journal lets the next open finish cleanup safely.
  try {
    await finishJournal(catalog, recovery, journal)
  } catch (error) {
    console.warn('Metadata saved; recovery cleanup is pending:', error)
  }
  return getSoundByPath(catalog.db, targets[0].target)!
}
