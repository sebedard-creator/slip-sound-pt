import { app, safeStorage, shell } from 'electron'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { FREESOUND_REDIRECT_URI, type FreesoundStatus } from '../shared/freesound'
import { webJson, WebHttpError } from './webRequest'

interface Credentials {
  apiKey?: string
  validatedAt?: number
  clientId?: string
  oauth?: { access: string; refresh: string; expiresAt: number; username: string }
}
interface Login {
  state: string; verifier: string; signature: string; expiresAt: number; controller: AbortController
}
const logins = new Map<number, Login>()
const listeners = new Set<(reset: boolean) => void>()
let mutations = Promise.resolve<unknown>(undefined)
const api = (path: string): URL => new URL(`https://freesound.org/apiv2/${path}`)
const filePath = (): string => join(app.getPath('userData'), 'api-keys.json')

function secureStorage(): boolean {
  return safeStorage.isEncryptionAvailable() &&
    !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
}
function secret(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 4096 || !/^[A-Za-z0-9._~+/-]+=*$/.test(value))
    throw new Error('Invalid Freesound credentials.')
  return value
}
function clientId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('Enter the Freesound Client ID.')
  return value
}
function signature(data: Credentials): string {
  return createHash('sha256').update(`${data.clientId}\0${data.apiKey}`).digest('hex')
}
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = mutations.catch(() => {}).then(work)
  mutations = next
  return next
}
function changed(reset: boolean): void {
  for (const listener of listeners) { try { listener(reset) } catch { /* A closing window cannot invalidate a saved key. */ } }
}
export function onFreesoundChanged(listener: (reset: boolean) => void): () => void {
  listeners.add(listener); return () => listeners.delete(listener)
}
async function readCredentials(): Promise<Credentials> {
  const path = filePath(), info = await lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error('API key storage is unavailable.')
  })
  if (!info) return {}
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw new Error('API key storage is invalid.')
  if (!secureStorage()) throw new Error('Secure key storage is unavailable. Unlock the system keychain and try again.')
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'))
    if (saved.version !== 1 || typeof saved.encrypted !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(saved.encrypted)) throw new Error()
    const data: Credentials = JSON.parse(safeStorage.decryptString(Buffer.from(saved.encrypted, 'base64')))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
    if (data.apiKey !== undefined) secret(data.apiKey)
    if (data.clientId !== undefined) clientId(data.clientId)
    if (data.validatedAt !== undefined && (!Number.isFinite(data.validatedAt) || data.validatedAt <= 0)) throw new Error()
    if (data.oauth) {
      secret(data.oauth.access); secret(data.oauth.refresh)
      if (!data.clientId || !Number.isFinite(data.oauth.expiresAt) || typeof data.oauth.username !== 'string' || data.oauth.username.length > 100) throw new Error()
    }
    return data
  } catch { throw new Error('Saved Freesound credentials cannot be unlocked. Restore access to the keychain or remove the saved credentials.') }
}
async function saveCredentials(data: Credentials): Promise<void> {
  if (!secureStorage()) throw new Error('Secure key storage is unavailable. Unlock the system keychain and try again.')
  const path = filePath(), existing = await lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('API key storage is invalid.')
  const encrypted = safeStorage.encryptString(JSON.stringify(data)).toString('base64')
  await mkdir(app.getPath('userData'), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify({ version: 1, encrypted })); await handle.sync() }
    finally { await handle.close() }
    await rename(temporary, path)
  } finally { await unlink(temporary).catch(() => {}) }
}

export function cancelFreesoundLogin(owner: number): void {
  logins.get(owner)?.controller.abort()
  logins.delete(owner)
}
function cancelLogins(): void { for (const owner of logins.keys()) cancelFreesoundLogin(owner) }

export async function freesoundStatus(owner?: number): Promise<FreesoundStatus> {
  if (owner !== undefined && logins.has(owner) && logins.get(owner)!.expiresAt <= Date.now()) cancelFreesoundLogin(owner)
  const connecting = owner !== undefined && (logins.get(owner)?.expiresAt ?? 0) > Date.now()
  try {
    const data = await readCredentials()
    return { hasKey: !!data.apiKey, keyValidated: !!data.apiKey && !!data.validatedAt,
      validatedAt: data.validatedAt, clientId: data.clientId ?? '', connected: !!data.oauth,
      username: data.oauth?.username, connecting, secureStorage: secureStorage() }
  } catch (error) {
    return { hasKey: true, keyValidated: false, clientId: '', connected: false, connecting: false,
      secureStorage: secureStorage(), error: error instanceof Error ? error.message : 'API key storage is unavailable.' }
  }
}

export async function validateFreesoundKey(id: unknown, draft: unknown): Promise<FreesoundStatus> {
  const chosenId = clientId(typeof id === 'string' ? id.trim() : id)
  if (typeof draft !== 'string' || draft.length > 4096) throw new Error('Enter a valid Freesound API key.')
  return serial(async () => {
    if (!secureStorage()) throw new Error('Secure key storage is unavailable. Unlock the system keychain and try again.')
    const previous = await readCredentials()
    const key = secret(typeof draft === 'string' && draft.trim() ? draft.trim() : previous.apiKey)
    const url = api('search/'); url.search = new URLSearchParams({ query: 'wind', page_size: '1', fields: 'id' }).toString()
    try {
      const result = await webJson<{ results?: unknown }>(url, { authorization: `Token ${key}` })
      if (!Array.isArray(result.results)) throw new Error('Invalid Freesound response.')
    } catch (error) {
      if (error instanceof WebHttpError && [401, 403].includes(error.status)) throw new Error('Freesound rejected this API key. Copy the Client secret / API key from your Freesound credentials page.')
      throw error
    }
    const same = previous.apiKey === key && previous.clientId === chosenId
    await saveCredentials({ apiKey: key, clientId: chosenId, validatedAt: Date.now(), ...(same && previous.oauth ? { oauth: previous.oauth } : {}) })
    cancelLogins(); changed(true)
    return freesoundStatus()
  })
}

export async function removeFreesoundCredentials(): Promise<FreesoundStatus> {
  cancelLogins()
  return serial(async () => {
    const info = await lstat(filePath()).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error('API key storage is invalid.')
    if (info) await unlink(filePath())
    changed(true); return freesoundStatus()
  })
}
export async function disconnectFreesound(): Promise<FreesoundStatus> {
  cancelLogins()
  return serial(async () => {
    const data = await readCredentials(); delete data.oauth
    await saveCredentials(data); changed(true); return freesoundStatus()
  })
}

export async function searchFreesound<T>(params: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const data = await readCredentials()
  if (!data.apiKey || !data.validatedAt) throw new Error('Validate your Freesound API key in Settings → API Keys first.')
  const key = data.apiKey, url = api('search/'); url.search = params.toString()
  try { return await webJson<T>(url, { authorization: `Token ${key}`, signal }) }
  catch (error) {
    if (error instanceof WebHttpError && [401, 403].includes(error.status)) {
      await serial(async () => {
        const current = await readCredentials()
        if (current.apiKey === key) { delete current.validatedAt; await saveCredentials(current); changed(false) }
      })
      throw new Error('Freesound rejected the saved API key. Validate it again in Settings → API Keys.')
    }
    throw error
  }
}

export async function beginFreesoundLogin(owner: number): Promise<FreesoundStatus> {
  const data = await readCredentials()
  if (!data.apiKey || !data.validatedAt || !data.clientId) throw new Error('Validate your Freesound API key and Client ID first.')
  cancelFreesoundLogin(owner)
  const login: Login = { state: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url'),
    signature: signature(data), expiresAt: Date.now() + 10 * 60 * 1000, controller: new AbortController() }
  logins.set(owner, login)
  const url = api('oauth2/authorize/')
  url.search = new URLSearchParams({ client_id: data.clientId, response_type: 'code', redirect_uri: FREESOUND_REDIRECT_URI,
    code_challenge: createHash('sha256').update(login.verifier).digest('base64url'), code_challenge_method: 'S256', state: login.state, scope: 'read' }).toString()
  try { await shell.openExternal(url.href) }
  catch { cancelFreesoundLogin(owner); throw new Error('The browser could not be opened for Freesound authorization.') }
  return freesoundStatus(owner)
}

interface TokenReply { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; token_type?: unknown }
function tokens(reply: TokenReply): { access: string; refresh: string; expiresAt: number } {
  const access = secret(reply.access_token), refresh = secret(reply.refresh_token)
  const seconds = Number(reply.expires_in)
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 31536000 ||
    (reply.token_type !== undefined && String(reply.token_type).toLowerCase() !== 'bearer')) throw new Error('Invalid Freesound authorization response.')
  return { access, refresh, expiresAt: Date.now() + seconds * 1000 }
}
export async function finishFreesoundLogin(owner: number, responseUrl: unknown): Promise<FreesoundStatus> {
  const login = logins.get(owner)
  if (!login || login.expiresAt <= Date.now()) { cancelFreesoundLogin(owner); throw new Error('Freesound connection expired. Start Connect again.') }
  const url = typeof responseUrl === 'string' && responseUrl.length <= 8192 ? URL.parse(responseUrl.trim()) : null
  const redirect = new URL(FREESOUND_REDIRECT_URI)
  const state = url?.searchParams.get('state') ?? ''
  if (!url || url.origin !== redirect.origin || url.pathname !== redirect.pathname || url.username || url.password || url.hash ||
      url.searchParams.getAll('state').length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(state) || state.length !== login.state.length ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(login.state))) {
    cancelFreesoundLogin(owner)
    throw new Error('Paste the complete final browser address, including code and state. Start Connect again if needed.')
  }
  if (url.searchParams.has('error')) { cancelFreesoundLogin(owner); throw new Error('Freesound authorization was declined.') }
  const code = secret(url.searchParams.get('code'))
  if (url.searchParams.getAll('code').length !== 1) throw new Error('Invalid Freesound authorization response.')
  return serial(async () => {
    try {
      const data = await readCredentials()
      if (signature(data) !== login.signature || logins.get(owner) !== login) throw new Error('Credentials changed. Start Connect again.')
      login.controller.signal.throwIfAborted()
      const reply = await webJson<TokenReply>(api('oauth2/access_token/'), { signal: login.controller.signal,
        form: new URLSearchParams({ client_id: data.clientId!, code_verifier: login.verifier, redirect_uri: FREESOUND_REDIRECT_URI,
          grant_type: 'authorization_code', code }) })
      const grant = tokens(reply)
      const user = await webJson<{ username?: unknown }>(api('me/'), { signal: login.controller.signal, authorization: `Bearer ${grant.access}` })
      if (typeof user.username !== 'string' || !user.username.trim()) throw new Error('Freesound did not identify the connected account.')
      login.controller.signal.throwIfAborted()
      if (logins.get(owner) !== login) throw new Error('Freesound connection was canceled.')
      await saveCredentials({ ...data, oauth: { ...grant, username: user.username.trim().slice(0, 100) } })
      if (logins.get(owner) === login) logins.delete(owner)
      changed(true)
      return await freesoundStatus()
    } catch (error) {
      if (login.controller.signal.aborted) throw new Error('Freesound connection was canceled.')
      if (error instanceof WebHttpError) throw new Error('Freesound authorization failed. Check Client ID / Redirect URI and start Connect again.')
      throw error
    } finally { if (logins.get(owner) === login) logins.delete(owner) }
  })
}

// Refresh is serialized with key replacement/removal. An older rejection cannot revoke a newer grant.
export async function freesoundAccessToken(forceRejectedToken?: string): Promise<string> {
  return serial(async () => {
    const data = await readCredentials(), oauth = data.oauth
    if (!data.apiKey || !data.validatedAt || !data.clientId || !oauth) throw new Error('Connect your Freesound account in Settings → API Keys to download originals.')
    if (oauth.expiresAt > Date.now() + 60000 && forceRejectedToken !== oauth.access) return oauth.access
    try {
      const grant = tokens(await webJson<TokenReply>(api('oauth2/access_token/'), {
        form: new URLSearchParams({ client_id: data.clientId, grant_type: 'refresh_token', refresh_token: oauth.refresh }) }))
      await saveCredentials({ ...data, oauth: { ...grant, username: oauth.username } })
      return grant.access
    } catch (error) {
      if (error instanceof WebHttpError && [400, 401, 403].includes(error.status)) {
        delete data.oauth; await saveCredentials(data); changed(false)
        throw new Error('Freesound authorization expired or was revoked. Connect again in Settings → API Keys.')
      }
      throw error
    }
  })
}

export async function rejectFreesoundAccess(token: string): Promise<void> {
  await serial(async () => {
    const data = await readCredentials()
    if (data.oauth?.access === token) { delete data.oauth; await saveCredentials(data); changed(false) }
  })
}
