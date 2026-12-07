import { APP_VERSION } from '../shared/appInfo'

export const WEB_USER_AGENT = `SlipSoundPT/${APP_VERSION} (https://github.com/sebedard-creator/slip-sound-pt)`

export class WebHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 429 ? 'Search limit reached. Try again in a moment.' : `The provider returned HTTP ${status}.`)
  }
}

export async function webJson<T>(url: URL, options: {
  signal?: AbortSignal; authorization?: string; form?: URLSearchParams
} = {}): Promise<T> {
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
  let response: Response
  try {
    response = await fetch(url, {
      signal, redirect: options.authorization || options.form ? 'error' : 'follow',
      method: options.form ? 'POST' : 'GET', body: options.form,
      headers: { 'User-Agent': WEB_USER_AGENT, 'Api-User-Agent': WEB_USER_AGENT, Accept: 'application/json',
        ...(options.authorization ? { Authorization: options.authorization } : {}),
        ...(options.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
    })
  } catch {
    if (options.signal?.aborted) throw options.signal.reason
    throw new Error('The provider could not be reached securely. Try again.')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new WebHttpError(response.status)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty provider response')
  const parts: Uint8Array[] = []; let bytes = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      bytes += result.value.length
      if (bytes > 8 * 1024 * 1024) throw new Error('Provider response is too large')
      parts.push(result.value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) as T }
  catch { throw new Error('Invalid provider response') }
}
