import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { assertMediaIdentity, copyUniqueMedia, readMediaIdentity } from '../../ptsl-local/media-identity.cjs'
import { mediaFilename } from '../shared/mediaNaming'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'slip-identity-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('rejects different content with the same filename and byte length', async () => {
  await mkdir(join(root, 'a')); await mkdir(join(root, 'b'))
  const a = join(root, 'a', 'same.wav'); const b = join(root, 'b', 'same.wav')
  await writeFile(a, Buffer.from([1, 2, 3, 4]))
  await writeFile(b, Buffer.from([1, 2, 3, 5]))
  const identity = await readMediaIdentity(a)
  expect(identity.bytes).toBe(4)
  expect(identity.sha256).toMatch(/^[a-f0-9]{64}$/)
  await expect(assertMediaIdentity(b, identity)).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
  await writeFile(b, await readFile(a))
  await expect(assertMediaIdentity(b, identity)).resolves.toEqual(identity)
})

it('detects a same-size replacement at the original path', async () => {
  const source = join(root, 'source.wav')
  await writeFile(source, 'abcd')
  const identity = await readMediaIdentity(source)
  await writeFile(source, 'abce')
  await expect(assertMediaIdentity(source, identity)).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
})

it('makes a fresh exclusive, byte-identical copy with a unique name and channel suffix', async () => {
  const source = join(root, 'original.L.wav')
  const data = Buffer.alloc(2 * 1024 * 1024 + 73, 0x37)
  data[data.length - 1] = 0x69
  await writeFile(source, data)
  const identity = await readMediaIdentity(source)
  const [a, b] = await Promise.all([copyUniqueMedia(source, root, identity), copyUniqueMedia(source, root, identity)])
  expect(a.path).not.toBe(b.path)
  expect(a.path).not.toBe(source)
  expect(basename(a.path)).toMatch(/\.L\.wav$/)
  expect((await readFile(a.path)).equals(data)).toBe(true)
  expect((await readFile(b.path)).equals(data)).toBe(true)
  expect((await readFile(source)).equals(data)).toBe(true)
})

it('does not copy an unverifiable source or accept a missing fingerprint', async () => {
  const source = join(root, 'source.wav')
  await writeFile(source, 'abcd')
  const identity = await readMediaIdentity(source)
  await writeFile(source, 'abce')
  const before = (await readdir(root)).sort()
  await expect(copyUniqueMedia(source, root, identity)).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
  await expect(assertMediaIdentity(source, { bytes: 4, sha256: '' })).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
  expect((await readdir(root)).sort()).toEqual(before)
})

it('replaces only the fixed-width ID when retrying a fully allocated metadata filename', async () => {
  const name = mediaFilename({ description: 'D'.repeat(40), library: 'L'.repeat(40), category: 'C'.repeat(40),
    source: 'S'.repeat(40) }, '123456abcdef', 'wav', '__mono', '.L')
  expect(Array.from(name)).toHaveLength(150)
  const source = join(root, name)
  await writeFile(source, 'verified media')
  const identity = await readMediaIdentity(source)
  const copy = await copyUniqueMedia(source, root, identity)
  const actual = basename(copy.path)
  expect(actual).not.toBe(name)
  expect(actual.replace(/_[a-f0-9]{12}(?=\.L\.wav$)/, '_123456abcdef')).toBe(name)
  expect(Array.from(actual)).toHaveLength(150)
  expect(await readFile(copy.path)).toEqual(await readFile(source))
})

it('reports measured byte progress and can cancel a full fingerprint read', async () => {
  const source = join(root, 'large.wav')
  const data = Buffer.alloc(3 * 1024 * 1024 + 17, 0x63)
  await writeFile(source, data)
  const progress: number[] = []
  const identity = await readMediaIdentity(source, { onProgress: (completed, total) => {
    expect(total).toBe(data.length); progress.push(completed)
  } })
  expect(progress[0]).toBe(0)
  expect(progress.at(-1)).toBe(identity.bytes)
  const controller = new AbortController()
  await expect(assertMediaIdentity(source, identity, { signal: controller.signal, onProgress: completed => {
    if (completed > 0) controller.abort()
  } })).rejects.toMatchObject({ name: 'AbortError' })
  expect((await readFile(source)).equals(data)).toBe(true)
})
