import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { request } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { WEB_USER_AGENT } from './webSounds'

const blocked = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) blocked.addSubnet(network, prefix, 'ipv4')
const globalV6 = new BlockList(); globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [network, prefix] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]] as const)
  blocked.addSubnet(network, prefix, 'ipv6')

export function publicAudioAddress(address: string): boolean {
  const type = isIP(address)
  return type === 4 ? !blocked.check(address, 'ipv4') : type === 6 &&
    globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

export class AudioDownloadHttpError extends Error {
  constructor(readonly status: number, readonly authenticationRejected: boolean) { super(`Audio download returned HTTP ${status}.`) }
}

export async function openWebAudio(raw: string, signal: AbortSignal, validators: { etag?: string; modified?: string; freesoundAccessToken?: string } = {}): Promise<{ response: IncomingMessage; url: string }> {
  let url = new URL(raw)
  if (validators.freesoundAccessToken && (url.origin !== 'https://freesound.org' || url.search ||
    !/^\/apiv2\/sounds\/[1-9]\d*\/download\/$/.test(url.pathname))) throw new Error('Invalid authenticated Freesound download endpoint.')
  for (let redirects = 0; redirects <= 5; redirects++) {
    signal.throwIfAborted()
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 4096)
      throw new Error('Only public HTTPS audio downloads are supported.')
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true, verbatim: true })
    signal.throwIfAborted()
    if (!addresses.length || addresses.some(item => !publicAudioAddress(item.address)))
      throw new Error('The audio address is not a public Internet endpoint.')
    const selected = addresses.find(item => item.family === 4) ?? addresses[0]
    // Pin the validated DNS answer to this connection; redirects are revalidated.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      // Download APIs may negotiate a JSON renderer before returning audio or a CDN redirect.
      const headers: Record<string, string> = { 'User-Agent': WEB_USER_AGENT, Accept: 'audio/*,application/octet-stream,*/*;q=0.1', 'Accept-Encoding': 'identity' }
      // Bearer credentials are scoped to the initial fixed API request, never its CDN redirects.
      if (redirects === 0 && validators.freesoundAccessToken) headers.Authorization = `Bearer ${validators.freesoundAccessToken}`
      if (validators.etag) headers['If-None-Match'] = validators.etag
      if (validators.modified) headers['If-Modified-Since'] = validators.modified
      const req = request(url, { signal, agent: false, family: selected.family,
        lookup: (_name, _options, callback) => callback(null, selected.address, selected.family), headers }, message => {
        // Retain stream errors until its async iterator is attached by the writer.
        message.on('error', () => {})
        resolve(message)
      })
      req.setTimeout(30000, () => req.destroy(new Error('Audio download stalled.')))
      req.on('error', reject); req.end()
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
      const destination = response.headers.location
      response.destroy()
      if (!destination) throw new Error('Audio download redirect has no destination.')
      url = new URL(destination, url)
      continue
    }
    if (response.statusCode !== 200 && response.statusCode !== 304) {
      response.destroy()
      throw new AudioDownloadHttpError(response.statusCode ?? 0, redirects === 0 && !!validators.freesoundAccessToken && response.statusCode === 401)
    }
    return { response, url: url.href }
  }
  throw new Error('Too many audio download redirects.')
}
