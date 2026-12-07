import { afterEach, expect, it, vi } from 'vitest'
import { Readable, PassThrough } from 'node:stream'
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
const remote = vi.hoisted(() => vi.fn())
vi.mock('./webDownload', () => ({ openWebAudio: remote }))
import { prepareSimilarityModel } from './similarityModel'
import { SIMILARITY_TEXT_ASSETS, similarityModelBytes } from './similarityModel'
const folders: string[] = []
afterEach(async () => {
  remote.mockReset()
  for (const folder of folders.splice(0)) {
    expect(dirname(folder)).toBe(tmpdir()); expect(basename(folder).startsWith('slip-model-')).toBe(true)
    await rm(folder, { recursive: true, force: true })
  }
})
async function folder(): Promise<string> { const value = await mkdtemp(join(tmpdir(), 'slip-model-')); folders.push(value); return value }
it.each([100, 541, 600])('rejects a %i-byte invalid model download without publishing it or replacing existing data', async length => {
  const root = await folder(), path = join(root, 'preprocessor_config.json')
  await writeFile(path, 'previous data')
  remote.mockResolvedValue({ response: Object.assign(Readable.from([Buffer.alloc(length)]), { statusCode: 200 }) })
  await expect(prepareSimilarityModel(root, new AbortController().signal, () => {})).rejects.toThrow(/verification|expected size/)
  expect(await readFile(path, 'utf8')).toBe('previous data')
  expect(await readdir(root)).toEqual(['preprocessor_config.json'])
})
it('cancels a stalled model download and removes only its partial staging file', async () => {
  const root = await folder(), controller = new AbortController()
  const stream = Object.assign(new PassThrough(), { statusCode: 200 })
  remote.mockResolvedValue({ response: stream })
  const pending = prepareSimilarityModel(root, controller.signal, () => {})
  await vi.waitFor(async () => expect((await readdir(root)).some(name => name.endsWith('.partial'))).toBe(true))
  controller.abort(new Error('Canceled by user'))
  await expect(pending).rejects.toThrow('Canceled by user')
  expect(await readdir(root)).toEqual([])
})

it('keeps optional text downloads pinned, bounded and separate from the existing audio model', async () => {
  expect(similarityModelBytes('text')).toBe(128713429)
  expect(SIMILARITY_TEXT_ASSETS.find(asset => asset.name.endsWith('.onnx'))?.sha256)
    .toBe('1a3df8b197e249816e08415fd040434c44762b2eea7eb7bf8a48a0f0bf3c14e5')
  const root = await folder(), audio = join(root, 'audio-model-sentinel')
  await writeFile(audio, 'Existing audio analysis/model must stay intact')
  remote.mockResolvedValue({ response: Object.assign(Readable.from([Buffer.alloc(1392)]), { statusCode: 200 }) })
  await expect(prepareSimilarityModel(root, new AbortController().signal, () => {}, 'text')).rejects.toThrow('verification')
  expect(await readFile(audio, 'utf8')).toBe('Existing audio analysis/model must stay intact')
  expect(await readdir(root)).toEqual(['audio-model-sentinel'])
})
