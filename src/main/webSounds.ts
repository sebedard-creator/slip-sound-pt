import type { WebSound, WebSoundPage, WebSoundSource } from '../shared/webSounds'
import { APP_VERSION } from '../shared/appInfo'

const pageSize = 20

export function isWebSoundPage(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return false
  return (url.hostname === 'openverse.org' && /^\/audio\/[0-9a-f-]+\/?$/i.test(url.pathname)) ||
    (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/wiki/File:'))
}

function audioPreview(value: string | undefined): string | undefined {
  const url = value && URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (url.hostname === 'upload.wikimedia.org' && url.pathname.startsWith('/wikipedia/commons/')) return url.href
  if (url.hostname === 'cdn.freesound.org' && url.pathname.startsWith('/previews/')) return url.href
  return undefined
}

async function requestJson<T>(url: URL): Promise<T> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(12_000),
    headers: { 'User-Agent': `SlipSoundPT/${APP_VERSION} (https://github.com/sebedard-creator/slip-sound-pt)`, Accept: 'application/json' }
  })
  if (response.status === 429) throw new Error('Search limit reached. Try again in a moment.')
  if (!response.ok) throw new Error(`The search provider returned HTTP ${response.status}.`)
  return response.json()
}

interface OpenverseResponse {
  page_count: number
  results: { id: string; title: string; license: string; source: string; url?: string }[]
}

interface CommonsResponse {
  error?: { info: string }
  continue?: { gsroffset: number }
  query?: { pages: {
    pageid: number
    title: string
    index?: number
    categories?: { title: string }[]
    imageinfo?: { mediatype: string; mime: string; url?: string; extmetadata?: { LicenseUrl?: { value: string } } }[]
  }[] }
}

export async function searchWebSounds(
  source: WebSoundSource, query: string, includeBy: boolean, page: number
): Promise<WebSoundPage> {
  if (typeof query !== 'string' || !query.trim() || query.length > 200 ||
      !Number.isInteger(page) || page < 1 || page > 1000) {
    throw new Error('Enter a search of 1 to 200 characters.')
  }

  if (source === 'openverse') {
    const url = new URL('https://api.openverse.org/v1/audio/')
    url.search = new URLSearchParams({
      q: query.trim(), license: includeBy ? 'cc0,by' : 'cc0',
      page_size: String(pageSize), page: String(page)
    }).toString()
    const data = await requestJson<OpenverseResponse>(url)
    const sounds: WebSound[] = []
    for (const item of data.results) {
      const page = `https://openverse.org/audio/${item.id}`
      if (!isWebSoundPage(page) || (item.license !== 'cc0' && !(includeBy && item.license === 'by'))) continue
      sounds.push({
        id: item.id, title: item.title || 'Untitled sound', source: item.source,
        license: item.license === 'cc0' ? 'CC0' : 'CC BY', page, previewUrl: audioPreview(item.url)
      })
    }
    return { sounds, nextPage: page < data.page_count ? page + 1 : null }
  }

  if (source !== 'commons') throw new Error('Unknown sound source.')
  const url = new URL('https://commons.wikimedia.org/w/api.php')
  url.search = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'search',
    gsrsearch: `${query.trim()} filetype:audio -deepcategory:"Pronunciation" -intitle:/LL\\-Q/`, gsrnamespace: '6',
    gsrlimit: String(pageSize), gsroffset: String((page - 1) * pageSize),
    prop: 'imageinfo|categories', cllimit: '500', iiprop: 'mediatype|mime|url|extmetadata', iiextmetadatafilter: 'LicenseUrl'
  }).toString()
  const data = await requestJson<CommonsResponse>(url)
  if (data.error) throw new Error(data.error.info)
  const sounds: WebSound[] = []
  for (const item of (data.query?.pages ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
    if (item.categories?.some(category => /pronunciation|wiktionary| language$/i.test(category.title))) continue
    const info = item.imageinfo?.[0]
    if (!info || (info.mediatype !== 'AUDIO' && !info.mime?.startsWith('audio/'))) continue
    const license = URL.parse(info.extmetadata?.LicenseUrl?.value ?? '')
    if (license?.hostname !== 'creativecommons.org') continue
    const cc0 = /^\/publicdomain\/zero\//.test(license.pathname)
    if (!cc0 && !(includeBy && /^\/licenses\/by\//.test(license.pathname))) continue
    if (!item.title.startsWith('File:')) continue
    const title = item.title.slice(5)
    sounds.push({
      id: String(item.pageid), title, source: 'Wikimedia Commons',
      license: cc0 ? 'CC0' : 'CC BY', previewUrl: audioPreview(info.url),
      page: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title.replaceAll(' ', '_'))}`
    })
  }
  return { sounds, nextPage: typeof data.continue?.gsroffset === 'number' ? page + 1 : null }
}
