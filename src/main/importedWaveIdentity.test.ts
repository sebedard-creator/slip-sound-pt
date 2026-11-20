import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  assertImportedWaveIdentity,
  assertMediaIdentity,
  readMediaIdentity
} from '../../ptsl-local/media-identity.cjs'

let root: string
let path: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ss-imported-wave-'))
  path = join(root, 'sound.wav')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function chunk(id: string, data: Buffer, declared = data.length): Buffer {
  const header = Buffer.alloc(8)
  header.write(id)
  header.writeUInt32LE(declared, 4)
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
}
function wave(rf64 = false, broadcast = false, frames = 4096): Buffer {
  const format = Buffer.alloc(16)
  format.writeUInt16LE(1)
  format.writeUInt16LE(2, 2)
  format.writeUInt32LE(48000, 4)
  format.writeUInt32LE(192000, 8)
  format.writeUInt16LE(4, 12)
  format.writeUInt16LE(16, 14)
  const pcm = Buffer.alloc(frames * 4, 0x37)
  const ds64 = Buffer.alloc(28)
  ds64.writeBigUInt64LE(BigInt(pcm.length), 8)
  ds64.writeBigUInt64LE(BigInt(frames), 16)
  const body = Buffer.concat([
    Buffer.from('WAVE'),
    ...(rf64 ? [chunk('ds64', ds64)] : []),
    chunk('fmt ', format),
    ...(broadcast ? [chunk('bext', Buffer.alloc(602))] : []),
    chunk('data', pcm, rf64 ? 0xffffffff : pcm.length)
  ])
  const header = Buffer.alloc(8)
  header.write(rf64 ? 'RF64' : 'RIFF')
  header.writeUInt32LE(rf64 ? 0xffffffff : body.length, 4)
  const result = Buffer.concat([header, body])
  if (rf64) result.writeBigUInt64LE(BigInt(result.length - 8), 20)
  return result
}
function append(original: Buffer, chunks: Buffer[]): Buffer {
  const result = Buffer.concat([original, ...chunks])
  if (result.toString('ascii', 0, 4) === 'RF64')
    result.writeBigUInt64LE(BigInt(result.length - 8), 20)
  else result.writeUInt32LE(result.length - 8, 4)
  return result
}
const metadata = (seed = 1): Buffer[] => [
  chunk('bext', Buffer.alloc(602, seed)),
  chunk('umid', Buffer.alloc(24, seed)),
  chunk('minf', Buffer.alloc(16, seed)),
  chunk('regn', Buffer.alloc(92, seed)),
  chunk('DGDA', Buffer.alloc(17373, seed))
]

it.each([false, true])(
  'accepts only appended Pro Tools metadata, returning the current strict fingerprint (RF64=%s)',
  async (rf64) => {
    const original = wave(rf64, false, 800000)
    await writeFile(path, original)
    const expected = await readMediaIdentity(path)
    await expect(assertImportedWaveIdentity(path, expected)).resolves.toEqual(expected)
    for (const seed of [1, 2, 3]) {
      const current = append(original, metadata(seed))
      await writeFile(path, current)
      const actual = await readMediaIdentity(path)
      expect(actual.sha256).not.toBe(expected.sha256)
      await expect(assertMediaIdentity(path, expected)).rejects.toMatchObject({
        code: 'MEDIA_IDENTITY_UNVERIFIED'
      })
      await expect(assertImportedWaveIdentity(path, expected)).resolves.toEqual(actual)
      expect((await readFile(path)).equals(current)).toBe(true)
    }
  }
)

it.each(['audio', 'format', 'metadata'] as const)(
  'rejects a changed original %s byte even with valid appended metadata',
  async (change) => {
    const original = wave(false, true)
    await writeFile(path, original)
    const expected = await readMediaIdentity(path)
    const current = append(original, metadata().slice(1))
    const offset = change === 'audio' ? original.length - 1 : change === 'format' ? 24 : 60
    current[offset] ^= 1
    await writeFile(path, current)
    await expect(assertImportedWaveIdentity(path, expected)).rejects.toMatchObject({
      code: 'MEDIA_IDENTITY_UNVERIFIED'
    })
  }
)

it.each(['data', 'fmt ', 'ds64', 'JUNK'])(
  'rejects an appended %s chunk rather than treating it as harmless metadata',
  async (id) => {
    const original = wave()
    await writeFile(path, original)
    const expected = await readMediaIdentity(path)
    await writeFile(path, append(original, [chunk(id, Buffer.alloc(16))]))
    await expect(assertImportedWaveIdentity(path, expected)).rejects.toMatchObject({
      code: 'MEDIA_IDENTITY_UNVERIFIED'
    })
  }
)

it('rejects duplicate BWF metadata when the original render already had a placement timestamp', async () => {
  const original = wave(false, true)
  await writeFile(path, original)
  const expected = await readMediaIdentity(path)
  await writeFile(path, append(original, metadata()))
  await expect(assertImportedWaveIdentity(path, expected)).rejects.toMatchObject({
    code: 'MEDIA_IDENTITY_UNVERIFIED'
  })
  await writeFile(path, append(original, metadata().slice(1)))
  await expect(assertImportedWaveIdentity(path, expected)).resolves.toBeDefined()
})

it.each(['riff-size', 'chunk-size', 'truncated-header', 'partial-audio', 'too-many-chunks'])(
  'rejects malformed metadata bounds: %s',
  async (kind) => {
    const original = wave()
    await writeFile(path, original)
    let expected = await readMediaIdentity(path)
    let current = append(original, metadata())
    if (kind === 'riff-size') current.writeUInt32LE(original.length - 8, 4)
    if (kind === 'chunk-size') current.writeUInt32LE(current.length, original.length + 4)
    if (kind === 'truncated-header') current = append(original, [Buffer.from('umid')])
    if (kind === 'too-many-chunks')
      current = append(
        original,
        Array.from({ length: 4097 }, () => chunk('umid', Buffer.alloc(24)))
      )
    if (kind === 'partial-audio') {
      const partial = original.subarray(0, original.length - 2)
      partial.writeUInt32LE(partial.length - 8, 4)
      await writeFile(path, partial)
      expected = await readMediaIdentity(path)
      current = append(partial, metadata())
    }
    await writeFile(path, current)
    await expect(assertImportedWaveIdentity(path, expected)).rejects.toMatchObject({
      code: 'MEDIA_IDENTITY_UNVERIFIED'
    })
  }
)

it('preserves cancellation and validates every byte without changing the file', async () => {
  const original = wave()
  await writeFile(path, original)
  const expected = await readMediaIdentity(path)
  const current = append(original, metadata())
  await writeFile(path, current)
  const controller = new AbortController()
  await expect(
    assertImportedWaveIdentity(path, expected, {
      signal: controller.signal,
      onProgress: (completed) => {
        if (completed > 0) controller.abort()
      }
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
  await expect(
    assertImportedWaveIdentity(path, { bytes: expected.bytes, sha256: '' })
  ).rejects.toMatchObject({ code: 'MEDIA_IDENTITY_UNVERIFIED' })
  expect(await readFile(path)).toEqual(current)
})
