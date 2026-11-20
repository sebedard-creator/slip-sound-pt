import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { serveAudioFile } from './audioProtocol'

let folder = ''
let file: string
const bytes = Buffer.from(Array.from({ length: 32 }, (_, index) => index))

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'slip-audio-protocol-')))
  file = join(folder, 'preview.wav')
  await writeFile(file, bytes)
})

afterEach(async () => {
  if (!folder) return
  expect(dirname(folder)).toBe(await realpath(tmpdir()))
  expect(basename(folder).startsWith('slip-audio-protocol-')).toBe(true)
  await rm(folder, { recursive: true, force: true })
  folder = ''
})

function headers(range?: string, origin = 'null'): Headers {
  return new Headers({ origin, ...(range ? { range } : {}) })
}

describe('streaming audio for amplified previews', () => {
  it('streams the original file and allows the packaged renderer origin', async () => {
    const response = await serveAudioFile(file, headers(), 'null')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('audio/wav')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('null')
    expect(response.headers.get('Vary')).toBe('Origin')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    expect(await readFile(file)).toEqual(bytes)
  })

  it.each([
    ['bytes=4-9', 4, 10],
    ['bytes=24-', 24, 32],
    ['bytes=-4', 28, 32]
  ] as const)('preserves exact seek bytes for %s', async (range, start, end) => {
    const response = await serveAudioFile(file, headers(range), 'null')
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe(`bytes ${start}-${end - 1}/32`)
    expect(response.headers.get('Content-Length')).toBe(String(end - start))
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('null')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(start, end))
  })

  it('rejects an out-of-bounds seek with renderer-readable range information', async () => {
    const response = await serveAudioFile(file, headers('bytes=40-'), 'null')
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */32')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('null')
  })

  it('does not grant CORS access to an unrelated origin', async () => {
    const response = await serveAudioFile(file, headers(undefined, 'https://unrelated.example'), 'null')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    await response.arrayBuffer()
  })

  it('allows only the exact configured development origin', async () => {
    const origin = 'http://localhost:5173'
    const response = await serveAudioFile(file, headers(undefined, origin), origin)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin)
    await response.arrayBuffer()
    const other = await serveAudioFile(file, headers(undefined, 'http://localhost:5174'), origin)
    expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull()
    await other.arrayBuffer()
  })
})
