import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { FREESOUND_REDIRECT_URI } from '../shared/freesound'

const state = vi.hoisted(() => ({ folder: '', secure: true, backend: 'unknown', open: vi.fn() }))
vi.mock('electron', async () => {
  const { createCipheriv, createDecipheriv, randomBytes } = await import('node:crypto')
  const key = Buffer.alloc(32, 17)
  return { app: { getPath: () => state.folder }, shell: { openExternal: state.open }, safeStorage: {
    isEncryptionAvailable: () => state.secure, getSelectedStorageBackend: () => state.backend,
    encryptString: (text: string): Buffer => {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decryptString: (bytes: Buffer): string => {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    }
  } }
})
import { beginFreesoundLogin, cancelFreesoundLogin, disconnectFreesound, finishFreesoundLogin, freesoundAccessToken,
  freesoundStatus, removeFreesoundCredentials, searchFreesound, validateFreesoundKey } from './freesoundAuth'
import { availableWebSources } from './webSounds'

const key = 'TestApiKeyAlpha0123456789', nextKey = 'TestApiKeyBeta9876543210'
const access = 'AccessTokenExample0123456789', refresh = 'RefreshTokenExample0123456789'
const fetcher = vi.fn<typeof fetch>()
const response = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status })
beforeEach(async () => {
  state.folder = await mkdtemp(join(tmpdir(), 'slip-freesound-'))
  state.secure = true; state.backend = 'unknown'; state.open.mockReset(); state.open.mockResolvedValue(undefined)
  fetcher.mockReset(); vi.stubGlobal('fetch', fetcher)
})
afterEach(async () => {
  cancelFreesoundLogin(1); cancelFreesoundLogin(2); vi.restoreAllMocks(); vi.unstubAllGlobals()
  expect(dirname(state.folder)).toBe(tmpdir()); expect(basename(state.folder).startsWith('slip-freesound-')).toBe(true)
  await rm(state.folder, { recursive: true, force: true })
})
async function save(): Promise<void> {
  fetcher.mockResolvedValueOnce(response({ results: [] }))
  await validateFreesoundKey('client-123', key)
}
async function login(expires = 3600): Promise<void> {
  await beginFreesoundLogin(1)
  const opened = new URL(state.open.mock.calls.at(-1)![0])
  const callback = new URL(FREESOUND_REDIRECT_URI)
  callback.search = new URLSearchParams({ code: 'AuthorizationCode123', state: opened.searchParams.get('state')! }).toString()
  fetcher.mockResolvedValueOnce(response({ access_token: access, refresh_token: refresh, expires_in: expires, token_type: 'Bearer' }))
    .mockResolvedValueOnce(response({ username: 'field-recorder', email: 'private@example.test' }))
  await finishFreesoundLogin(1, callback.href)
}

it('starts without Freesound and validates through a fixed authenticated endpoint before encrypted storage', async () => {
  expect((await freesoundStatus()).hasKey).toBe(false)
  expect(await availableWebSources()).not.toContain('freesound')
  await save()
  expect(await freesoundStatus()).toMatchObject({ hasKey: true, keyValidated: true, clientId: 'client-123', connected: false })
  expect(await availableWebSources()).toContain('freesound')
  const [url, options] = fetcher.mock.calls[0]
  expect(new URL(String(url)).pathname).toBe('/apiv2/search/')
  expect(String(url)).not.toContain(key)
  expect(new Headers(options?.headers).get('Authorization')).toBe(`Token ${key}`)
  expect(options?.redirect).toBe('error')
  const stored = await readFile(join(state.folder, 'api-keys.json'), 'utf8')
  expect(stored).not.toContain(key)
  expect(stored).not.toContain('client-123')
  expect(JSON.stringify(await freesoundStatus())).not.toContain(key)
})

it('retains the previous encrypted key when a replacement fails validation and never echoes the rejected key', async () => {
  await save(); const before = await readFile(join(state.folder, 'api-keys.json'))
  fetcher.mockResolvedValueOnce(response({ detail: nextKey }, 401))
  const error = await validateFreesoundKey('client-123', nextKey).catch(value => value as Error)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toContain('rejected')
  expect((error as Error).message).not.toContain(nextKey)
  expect(await readFile(join(state.folder, 'api-keys.json'))).toEqual(before)
  expect((await freesoundStatus()).keyValidated).toBe(true)
})

it('refuses unavailable or plaintext encryption backends without sending or saving a key', async () => {
  state.secure = false
  await expect(validateFreesoundKey('client-123', key)).rejects.toThrow('Secure key storage')
  state.secure = true; state.backend = 'basic_text'; vi.stubGlobal('process', { ...process, platform: 'linux' })
  await expect(validateFreesoundKey('client-123', key)).rejects.toThrow('Secure key storage')
  expect(fetcher).not.toHaveBeenCalled()
})

it('preserves damaged credential files until explicit removal', async () => {
  await writeFile(join(state.folder, 'api-keys.json'), '{damaged')
  expect((await freesoundStatus()).error).toContain('cannot be unlocked')
  await expect(validateFreesoundKey('client-123', key)).rejects.toThrow('cannot be unlocked')
  expect(await readFile(join(state.folder, 'api-keys.json'), 'utf8')).toBe('{damaged')
  await removeFreesoundCredentials()
  expect((await freesoundStatus()).hasKey).toBe(false)
})

it('uses fresh PKCE/state, binds the complete redirect to its owner and stores only encrypted OAuth tokens', async () => {
  await save(); await beginFreesoundLogin(1)
  const first = new URL(state.open.mock.calls[0][0])
  await beginFreesoundLogin(1)
  const opened = new URL(state.open.mock.calls[1][0])
  expect(opened.searchParams.get('state')).not.toBe(first.searchParams.get('state'))
  expect(opened.searchParams.get('code_challenge_method')).toBe('S256')
  expect(opened.searchParams.get('redirect_uri')).toBe(FREESOUND_REDIRECT_URI)
  expect(opened.href).not.toContain(key)
  const callback = new URL(FREESOUND_REDIRECT_URI)
  callback.search = new URLSearchParams({ code: 'AuthorizationCode123', state: opened.searchParams.get('state')! }).toString()
  await expect(finishFreesoundLogin(2, callback.href)).rejects.toThrow('expired')
  fetcher.mockResolvedValueOnce(response({ access_token: access, refresh_token: refresh, expires_in: 3600 }))
    .mockResolvedValueOnce(response({ username: 'field-recorder', email: 'private@example.test' }))
  const status = await finishFreesoundLogin(1, callback.href)
  expect(status).toMatchObject({ connected: true, connecting: false, username: 'field-recorder' })
  const tokenRequest = fetcher.mock.calls.find(([url]) => String(url).includes('/access_token/'))!
  const body = new URLSearchParams(String(tokenRequest[1]!.body))
  expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(opened.searchParams.get('code_challenge'))
  expect(body.get('code')).toBe('AuthorizationCode123')
  expect(body.has('client_secret')).toBe(false)
  expect(tokenRequest[1]?.method).toBe('POST')
  expect(tokenRequest[1]?.redirect).toBe('error')
  expect(new Headers(tokenRequest[1]?.headers).get('Authorization')).toBeNull()
  const stored = await readFile(join(state.folder, 'api-keys.json'), 'utf8')
  for (const value of [key, access, refresh, 'private@example.test']) {
    expect(stored).not.toContain(value); expect(JSON.stringify(status)).not.toContain(value)
  }
  await expect(finishFreesoundLogin(1, callback.href)).rejects.toThrow('expired')
})

it.each(['wrong-state', 'unicode-state', 'foreign-host', 'code-only'])('rejects %s before exchanging an authorization code', async kind => {
  await save(); await beginFreesoundLogin(1)
  const opened = new URL(state.open.mock.calls[0][0]), callback = new URL(FREESOUND_REDIRECT_URI)
  callback.search = new URLSearchParams({ code: 'AuthorizationCode123', state: opened.searchParams.get('state')! }).toString()
  if (kind === 'wrong-state') callback.searchParams.set('state', 'x'.repeat(43))
  if (kind === 'unicode-state') callback.searchParams.set('state', 'é'.repeat(43))
  if (kind === 'foreign-host') callback.hostname = 'freesound.org.evil.example'
  await expect(finishFreesoundLogin(1, kind === 'code-only' ? 'AuthorizationCode123' : callback.href)).rejects.toThrow('complete final browser address')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('refreshes once for concurrent original downloads and retains only the latest encrypted refresh token', async () => {
  await save(); await login(1)
  fetcher.mockResolvedValueOnce(response({ access_token: 'NewAccess123', refresh_token: 'NewRefresh123', expires_in: 3600 }))
  const start = fetcher.mock.calls.length
  expect(await Promise.all([freesoundAccessToken(), freesoundAccessToken()])).toEqual(['NewAccess123', 'NewAccess123'])
  expect(fetcher.mock.calls.length - start).toBe(1)
  const body = new URLSearchParams(String(fetcher.mock.calls.at(-1)![1]!.body))
  expect(body.get('grant_type')).toBe('refresh_token')
  expect(body.get('refresh_token')).toBe(refresh)
  expect(await freesoundAccessToken(access)).toBe('NewAccess123')
  expect(fetcher.mock.calls.length - start).toBe(1)
})

it('disconnects revoked OAuth grants while retaining validated-key search access', async () => {
  await save(); await login(1)
  fetcher.mockResolvedValueOnce(response({ error: 'invalid_grant' }, 400))
  await expect(freesoundAccessToken()).rejects.toThrow('revoked')
  expect(await freesoundStatus()).toMatchObject({ connected: false, keyValidated: true })
  expect(await availableWebSources()).toContain('freesound')
})

it('disconnects locally without deleting the validated key, then removes all credentials explicitly', async () => {
  await save(); await login()
  expect(await disconnectFreesound()).toMatchObject({ connected: false, keyValidated: true })
  expect(await removeFreesoundCredentials()).toMatchObject({ connected: false, hasKey: false, keyValidated: false })
  expect(await availableWebSources()).not.toContain('freesound')
})

it('does not invalidate a newly saved key when an older in-flight search is rejected', async () => {
  await save()
  let release: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const pending = searchFreesound(new URLSearchParams({ query: 'rain' })).catch(error => error)
  for (let i = 0; i < 50 && fetcher.mock.calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 2))
  fetcher.mockResolvedValueOnce(response({ results: [] }))
  await validateFreesoundKey('client-456', nextKey)
  release!(response({}, 401)); await pending
  expect(await freesoundStatus()).toMatchObject({ keyValidated: true, clientId: 'client-456' })
})

it('honors credential removal queued after validation without resurrecting the new key', async () => {
  let release: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const validation = validateFreesoundKey('client-123', key)
  for (let i = 0; i < 50 && !fetcher.mock.calls.length; i++) await new Promise(resolve => setTimeout(resolve, 2))
  const removal = removeFreesoundCredentials()
  release!(response({ results: [] }))
  await validation; await removal
  expect((await freesoundStatus()).hasKey).toBe(false)
})
