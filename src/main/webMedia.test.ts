import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { Readable, PassThrough } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { searchWebSounds } from './webSounds'
import { prepareProToolsTransfer } from './proToolsTransfer'
import { prepareWebSound, webSpotSource, cancelWebPreparation, closeWebMedia, releaseWebSelection } from './webMedia'
import { AudioDownloadHttpError } from './webDownload'

const state = vi.hoisted(() => ({ folder: '', open: vi.fn(), access: vi.fn(), reject: vi.fn(), ready: false, connected: false, providerSearch: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => state.folder } }))
vi.mock('./webDownload', async importOriginal => ({
  AudioDownloadHttpError: (await importOriginal<typeof import('./webDownload')>()).AudioDownloadHttpError,
  openWebAudio: state.open
}))
vi.mock('./freesoundAuth', () => ({
  freesoundStatus: async () => ({ keyValidated: state.ready, secureStorage: true, connected: state.connected }),
  searchFreesound: state.providerSearch, freesoundAccessToken: state.access, rejectFreesoundAccess: state.reject
}))
let bytes: Buffer
const audio = (): string => join(state.folder, 'cache', 'internet', 'audio')
const cc0 = 'https://creativecommons.org/publicdomain/zero/1.0/'

function message(data = bytes, status = 200, headers: Record<string, string> = {}): IncomingMessage {
  return Object.assign(Readable.from([data.subarray(0, 71), data.subarray(71)]), {
    statusCode: status, headers: { 'content-type': 'audio/wav', 'content-length': String(data.length), etag: 'audio-v1', ...headers }
  }) as unknown as IncomingMessage
}
async function result(): Promise<string> {
  const page = await searchWebSounds('openverse', 'rain', false, 1)
  return page.sounds[0].id
}
beforeEach(async () => {
  state.access.mockReset(); state.reject.mockReset(); state.reject.mockResolvedValue(undefined)
  state.providerSearch.mockReset(); state.ready = false; state.connected = false
  state.folder = await mkdtemp(join(tmpdir(), 'slip-internet-'))
  bytes = Buffer.alloc(44 + 4800 * 8)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(384000, 28); bytes.writeUInt16LE(8, 32); bytes.writeUInt16LE(32, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40)
  for (let i = 0; i < 4800; i++) { bytes.writeFloatLE(.2 * Math.sin(i / 10), 44 + i * 8); bytes.writeFloatLE(.1 * Math.sin(i / 17), 48 + i * 8) }
  state.open.mockReset(); state.open.mockImplementation(async () => ({ response: message(), url: 'https://audio.example.org/rain.wav' }))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ page_count: 1, results: [{
    id: '11111111-1111-1111-1111-111111111111', title: 'Rain clip', creator: 'Field recorder', source: 'Test bank',
    filetype: 'wav', license_url: cc0, url: 'https://audio.example.org/rain.wav'
  }] }))))
})
afterEach(async () => {
  closeWebMedia(); vi.unstubAllGlobals(); vi.restoreAllMocks()
  expect(dirname(state.folder)).toBe(tmpdir())
  expect(basename(state.folder).startsWith('slip-internet-')).toBe(true)
  await rm(state.folder, { recursive: true, force: true })
})

it('downloads a verified managed file, previews without a local catalog and reuses stable session media with provenance', async () => {
  const id = await result(), notices: unknown[] = []
  const asset = await prepareWebSound(1, id, randomUUID(), update => notices.push(update))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  expect(asset.row).toMatchObject({ channels: 2, sample_rate: 48000, filesize: bytes.length, popularity: 0 })
  expect(asset.row.metadata).toMatchObject({ description: 'Rain clip', library: 'Test bank', source: 'Field recorder' })
  expect(asset.row.path).toBe(join(audio(), sha256 + '.wav'))
  expect(await readFile(asset.row.path)).toEqual(bytes)
  expect(notices.length).toBeGreaterThan(0)
  const again = await prepareWebSound(1, id, randomUUID(), () => {})
  expect(again.row.path).toBe(asset.row.path)
  expect(again.row.id).toBe(asset.row.id)
  expect(state.open).toHaveBeenCalledTimes(1)
  const source = await webSpotSource(id, asset.row.path), session = join(state.folder, 'Audio Files')
  await mkdir(session)
  try {
    const request = { sourcePath: source.row.path, naming: source.naming, origin: source.origin,
      region: null, preserveHandles: true, profile: { sampleRate: 48000, bitDepth: 24 as const, channels: 'interleaved' as const } }
    const first = await prepareProToolsTransfer(request, session, source.identity)
    const second = await prepareProToolsTransfer(request, session, source.identity)
    expect(first.files).toEqual(second.files)
    expect(first.files[0].path).toContain('Rain clip')
    const registry = new DatabaseSync(join(first.folder, 'transfers.sqlite'), { readOnly: true })
    try {
      const row = registry.prepare('SELECT details FROM media LIMIT 1').get()!
      expect(JSON.parse(row.details as string).origin).toMatchObject({ title: 'Rain clip', creator: 'Field recorder', license: 'CC0', licenseUrl: cc0 })
    } finally { registry.close() }
  } finally { source.release(); source.release() }
  releaseWebSelection(1)
})

async function originalResult(): Promise<string> {
  state.ready = true; state.connected = true
  state.providerSearch.mockResolvedValue({ next: null, results: [{ id: 321, name: 'Native wind.wav',
    username: 'Recorder', url: 'https://freesound.org/people/Recorder/sounds/321/', license: cc0, type: 'wav', channels: 2,
    previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/321.mp3' } }] })
  return (await searchWebSounds('freesound', 'wind', true, 1)).sounds[0].id
}

it('downloads an OAuth-protected original and keeps tokens out of cache/provenance', async () => {
  const id = await originalResult(), token = 'PrivateOriginalAccess123'
  state.access.mockResolvedValue(token)
  const asset = await prepareWebSound(1, id, randomUUID(), () => {})
  expect(state.open.mock.calls[0][0]).toBe('https://freesound.org/apiv2/sounds/321/download/')
  expect(state.open.mock.calls[0][2].freesoundAccessToken).toBe(token)
  expect(asset.sound).toMatchObject({ rendition: 'original', format: 'WAV', filename: 'Native wind.wav' })
  const source = await webSpotSource(id, asset.row.path)
  try {
    expect(source.origin).toMatchObject({ rendition: 'original', mediaUrl: 'https://freesound.org/apiv2/sounds/321/download/' })
    expect(JSON.stringify(source)).not.toContain(token)
    const db = new DatabaseSync(join(state.folder, 'cache', 'internet', 'internet.sqlite'), { readOnly: true })
    try { expect(JSON.stringify(db.prepare('SELECT * FROM web_assets').all())).not.toContain(token) }
    finally { db.close() }
  } finally { source.release() }
})

it('refreshes a rejected original access token once and never downgrades to a preview', async () => {
  const id = await originalResult()
  state.access.mockResolvedValueOnce('OldAccess123').mockResolvedValueOnce('NewAccess123')
  state.open.mockRejectedValueOnce(new AudioDownloadHttpError(401, true))
  await prepareWebSound(1, id, randomUUID(), () => {})
  expect(state.access.mock.calls).toEqual([[], ['OldAccess123']])
  expect(state.open).toHaveBeenCalledTimes(2)
  expect(state.open.mock.calls.map(call => call[2].freesoundAccessToken)).toEqual(['OldAccess123', 'NewAccess123'])
  expect(state.open.mock.calls.every(call => call[0] === 'https://freesound.org/apiv2/sounds/321/download/')).toBe(true)
})

it('stops after repeated original authorization rejection without storing audio or falling back', async () => {
  const id = await originalResult()
  state.access.mockResolvedValueOnce('OldAccess123').mockResolvedValueOnce('NewAccess123')
  state.open.mockRejectedValue(new AudioDownloadHttpError(401, true))
  await expect(prepareWebSound(1, id, randomUUID(), () => {})).rejects.toThrow('Connect again')
  expect(state.open).toHaveBeenCalledTimes(2)
  expect(state.reject).toHaveBeenCalledWith('NewAccess123')
  expect(await readdir(audio())).toEqual([])
})

it('revalidates a new search with HTTP validators and retains the same verified file on 304', async () => {
  const id = await result(), first = await prepareWebSound(1, id, randomUUID(), () => {})
  await new Promise(resolve => setTimeout(resolve, 5)); await result()
  state.open.mockResolvedValueOnce({ response: message(Buffer.alloc(0), 304), url: 'https://audio.example.org/rain.wav' })
  const next = await prepareWebSound(1, id, randomUUID(), () => {})
  expect(next.row.path).toBe(first.row.path)
  expect(state.open.mock.calls[1][2]).toMatchObject({ etag: 'audio-v1' })
  expect(await readFile(first.row.path)).toEqual(bytes)
})

it('repairs a corrupt disposable cache copy without changing unrelated files', async () => {
  const id = await result(), first = await prepareWebSound(1, id, randomUUID(), () => {})
  const changed = Buffer.from(bytes); changed[changed.length - 2] ^= 1
  await writeFile(first.row.path, changed)
  const unrelated = join(state.folder, 'original.wav'); await writeFile(unrelated, changed)
  const repaired = await prepareWebSound(1, id, randomUUID(), () => {})
  expect(repaired.row.path).toBe(first.row.path)
  expect(await readFile(repaired.row.path)).toEqual(bytes)
  expect(await readFile(unrelated)).toEqual(changed)
  expect(state.open).toHaveBeenCalledTimes(2)
})

it('binds Spot to the asset ID/path and refuses media changed after its expected identity was captured', async () => {
  const id = await result(), asset = await prepareWebSound(1, id, randomUUID(), () => {})
  await expect(webSpotSource(id, join(state.folder, 'outside.wav'))).rejects.toThrow('changed')
  const source = await webSpotSource(id, asset.row.path), changed = Buffer.from(bytes)
  changed[changed.length - 1] ^= 1; await writeFile(asset.row.path, changed)
  const destination = join(state.folder, 'Audio Files'); await mkdir(destination)
  try {
    await expect(prepareProToolsTransfer({ sourcePath: asset.row.path, region: null,
      profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' } }, destination, source.identity)).rejects.toThrow(/identity/i)
  } finally { source.release() }
  expect(await readdir(destination)).toEqual([])
})

it('cancels a stalled download by request owner and removes its partial staging file', async () => {
  const id = await result(), stream = Object.assign(new PassThrough(), { statusCode: 200,
    headers: { 'content-type': 'audio/wav', 'content-length': String(bytes.length) } })
  state.open.mockResolvedValueOnce({ response: stream, url: 'https://audio.example.org/rain.wav' })
  const requestId = randomUUID(), pending = prepareWebSound(1, id, requestId, () => {})
  await vi.waitFor(async () => expect((await readdir(audio())).some(name => name.endsWith('.tmp'))).toBe(true))
  expect(cancelWebPreparation(2, requestId)).toBe(false)
  expect(cancelWebPreparation(1, 'wrong-request')).toBe(false)
  expect(cancelWebPreparation(1, requestId)).toBe(true)
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(await readdir(audio())).toEqual([])
})

it('refuses incomplete, oversized and HTML downloads without publishing audio', async () => {
  const id = await result()
  state.open.mockResolvedValueOnce({ response: message(bytes.subarray(0, 100), 200, { 'content-length': String(bytes.length) }), url: 'https://audio.example.org/rain.wav' })
  await expect(prepareWebSound(1, id, randomUUID(), () => {})).rejects.toThrow('incomplete')
  state.open.mockResolvedValueOnce({ response: message(Buffer.alloc(0), 200, { 'content-length': String(256 * 1024 * 1024 + 1) }), url: 'https://audio.example.org/rain.wav' })
  await expect(prepareWebSound(1, id, randomUUID(), () => {})).rejects.toThrow('256 MB')
  state.open.mockResolvedValueOnce({ response: message(Buffer.from('<html>Login</html>'), 200, { 'content-type': 'text/html' }), url: 'https://audio.example.org/login' })
  await expect(prepareWebSound(1, id, randomUUID(), () => {})).rejects.toThrow('web page')
  state.open.mockResolvedValueOnce({ response: message(Buffer.from('{"detail":"API response"}'), 200, { 'content-type': 'application/json' }), url: 'https://audio.example.org/api' })
  await expect(prepareWebSound(1, id, randomUUID(), () => {})).rejects.toThrow('web page')
  expect(await readdir(audio())).toEqual([])
})

it('cleans only abandoned owned staging files at cache startup', async () => {
  const id = await result(); await mkdir(audio(), { recursive: true })
  const abandoned = join(audio(), `download-${randomUUID()}.tmp`), unrelated = join(audio(), 'notes.txt')
  await writeFile(abandoned, 'partial'); await writeFile(unrelated, 'Keep')
  await prepareWebSound(1, id, randomUUID(), () => {})
  expect((await readdir(audio())).some(name => name.endsWith('.tmp'))).toBe(false)
  expect(await readFile(unrelated, 'utf8')).toBe('Keep')
})
