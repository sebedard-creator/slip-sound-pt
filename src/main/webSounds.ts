import { createHash } from 'node:crypto'
import { webJson } from './webRequest'
import { freesoundStatus, searchFreesound } from './freesoundAuth'
export { WEB_USER_AGENT } from './webRequest'
import { WEB_SOURCES, type WebSound, type WebSoundPage, type WebSoundSource } from '../shared/webSounds'

export interface TrustedWebSound { sound: WebSound; remoteId: string; mediaUrl?: string; seen: number }
const known = new Map<string, TrustedWebSound>()

export function cleanWebText(value: unknown, maximum = 2048): string {
  if (Array.isArray(value)) value = value.join(' ')
  if (typeof value !== 'string') return ''
  return value.replace(/<[^>]*>/g, ' ').replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, entity =>
    ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' })[entity]!)
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code: string) => {
      const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code)
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
    })
    // Provider metadata may contain ASCII controls; strip them before display or naming.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maximum)
}

export function webLicense(value: unknown, includeBy: boolean): Pick<WebSound, 'license' | 'licenseUrl'> | undefined {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.hostname !== 'creativecommons.org' || url.username || url.password || url.port) return
  url.protocol = 'https:'
  if (/^\/publicdomain\/zero\/1\.0(?:\/|$)/.test(url.pathname)) return { license: 'CC0', licenseUrl: url.href }
  if (/^\/publicdomain\/mark\/1\.0(?:\/|$)/.test(url.pathname)) return { license: 'Public domain', licenseUrl: url.href }
  if (includeBy && /^\/licenses\/by\/(?:1\.0|2\.0|2\.5|3\.0|4\.0)(?:\/|$)/.test(url.pathname)) return { license: 'CC BY', licenseUrl: url.href }
  return undefined
}

export function isWebSoundPage(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return false
  return (url.hostname === 'openverse.org' && /^\/audio\/[0-9a-f-]+\/?$/i.test(url.pathname)) ||
    (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/wiki/File:')) ||
    (url.hostname === 'archive.org' && /^\/details\/[^/]+\/?$/.test(url.pathname)) ||
    (url.hostname === 'images.nasa.gov' && /^\/details(?:\/|-).+/.test(url.pathname)) ||
    (url.hostname === 'www.gbif.org' && /^\/occurrence\/\d+\/?$/.test(url.pathname))
    || (url.hostname === 'freesound.org' && /^\/people\/[^/]+\/sounds\/[1-9]\d*\/?$/.test(url.pathname))
}

function mediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  return url.href
}

function register(provider: WebSoundSource, remoteId: string, fields: Omit<WebSound, 'id' | 'provider'>, audio?: string): WebSound {
  const id = createHash('sha256').update(`${provider}\0${remoteId}\0${audio ?? ''}`).digest('hex')
  const sound = { ...fields, id, provider }
  known.delete(id); known.set(id, { sound, remoteId, mediaUrl: audio, seen: Date.now() })
  if (known.size > 10000) known.delete(known.keys().next().value!)
  return sound
}

export function trustedWebSound(id: unknown): TrustedWebSound {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || !known.has(id))
    throw new Error('This Internet result expired. Run the search again.')
  return known.get(id)!
}

async function json<T>(url: URL, signal?: AbortSignal): Promise<T> {
  return webJson<T>(url, { signal })
}

function filename(url: string, fallback: string): string {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || fallback).slice(0, 240) }
  catch { return fallback }
}
function duration(value: unknown): number | null {
  const seconds = Number(value)
  return value !== null && value !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : null
}
function format(name: string): string { return name.split('.').pop()?.toUpperCase().slice(0, 8) ?? '' }

// Provider JSON is untrusted; normalization below accepts only selected audio/rights fields.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiObject = Record<string, any>

export async function availableWebSources(): Promise<WebSoundSource[]> {
  const status = await freesoundStatus()
  return WEB_SOURCES.filter(source => source.id !== 'freesound' || (status.keyValidated && status.secureStorage)).map(source => source.id)
}

export async function searchWebSounds(source: WebSoundSource, query: string, includeBy: boolean, page: number, signal?: AbortSignal): Promise<WebSoundPage> {
  if (!WEB_SOURCES.some(item => item.id === source) || typeof query !== 'string' || !query.trim() || query.length > 200 ||
      typeof includeBy !== 'boolean' || !Number.isInteger(page) || page < 1 || page > 1000)
    throw new Error('Choose a source and enter a search of 1 to 200 characters.')
  signal?.throwIfAborted()
  if (source === 'freesound') {
    const status = await freesoundStatus()
    if (!status.keyValidated) throw new Error('Validate your Freesound API key in Settings → API Keys first.')
    const pageSize = 100
    const params = new URLSearchParams({ query: query.trim(), page: String(page), page_size: String(pageSize),
      fields: 'id,name,description,url,username,license,duration,channels,previews,type',
      filter: includeBy ? 'license:("Creative Commons 0" OR "Attribution")' : 'license:"Creative Commons 0"' })
    const data = await searchFreesound<ApiObject>(params, signal), sounds: WebSound[] = []
    for (const item of (Array.isArray(data.results) ? data.results : []).slice(0, pageSize)) {
      const rights = webLicense(item.license, includeBy), landing = mediaUrl(item.url)
      if (!Number.isSafeInteger(item.id) || item.id <= 0 || !rights || !isWebSoundPage(landing)) continue
      const preview = mediaUrl(item.previews?.['preview-hq-mp3']) ?? mediaUrl(item.previews?.['preview-hq-ogg'])
      const audio = status.connected ? `https://freesound.org/apiv2/sounds/${item.id}/download/` : preview
      if (!audio) continue
      const name = status.connected ? cleanWebText(item.name, 240) || `${item.id}.${cleanWebText(item.type, 8) || 'wav'}` : filename(audio, `${item.id}-preview.mp3`)
      sounds.push(register(source, String(item.id), { title: cleanWebText(item.name, 512) || name,
        description: cleanWebText(item.description) || cleanWebText(item.name), source: 'Freesound', creator: cleanWebText(item.username, 512),
        ...rights, page: landing, filename: name, format: status.connected ? cleanWebText(item.type, 8).toUpperCase() || format(name) : format(name),
        duration: duration(item.duration), ...(Number.isInteger(item.channels) && item.channels > 0 && item.channels <= 32 ? { channels: item.channels } : {}),
        rendition: status.connected ? 'original' : 'preview', previewUrl: preview }, audio))
    }
    signal?.throwIfAborted()
    return { sounds, nextPage: typeof data.next === 'string' && data.next ? page + 1 : null }
  }
  if (source === 'openverse') {
    const url = new URL('https://api.openverse.org/v1/audio/')
    url.search = new URLSearchParams({ q: query.trim(), license: includeBy ? 'cc0,by' : 'cc0', page_size: '20', page: String(page) }).toString()
    const data = await json<ApiObject>(url, signal), sounds: WebSound[] = []
    for (const item of (Array.isArray(data.results) ? data.results : []).slice(0, 20)) {
      const rights = webLicense(item.license_url, includeBy)
      const audio = mediaUrl(item.url), landing = `https://openverse.org/audio/${item.id}`
      if (!rights || !audio || !isWebSoundPage(landing)) continue
      const name = filename(audio, 'audio'), host = new URL(audio).hostname
      const preview = (host === 'freesound.org' || host.endsWith('.freesound.org')) && /\/previews\//.test(new URL(audio).pathname)
      sounds.push(register(source, String(item.id), { title: cleanWebText(item.title, 512) || name,
        description: cleanWebText(item.title), source: cleanWebText(item.source, 100) || 'Openverse', creator: cleanWebText(item.creator, 512),
        ...rights, page: landing, filename: name, format: cleanWebText(item.filetype, 8).toUpperCase() || format(name),
        duration: duration(item.duration === undefined ? null : Number(item.duration) / 1000), rendition: preview ? 'preview' : 'original', previewUrl: audio }, audio))
    }
    signal?.throwIfAborted()
    return { sounds, nextPage: page < Number(data.page_count) ? page + 1 : null }
  }
  if (source === 'commons') {
    const url = new URL('https://commons.wikimedia.org/w/api.php')
    url.search = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', generator: 'search',
      gsrsearch: `${query.trim()} filetype:audio -deepcategory:"Pronunciation" -intitle:/LL\\-Q/`, gsrnamespace: '6', gsrlimit: '20', gsroffset: String((page - 1) * 20),
      prop: 'imageinfo', iiprop: 'mediatype|mime|url|extmetadata', iiextmetadatafilter: 'LicenseUrl|Artist|ImageDescription|Duration|Attribution|Credit|Categories' }).toString()
    const data = await json<ApiObject>(url, signal), sounds: WebSound[] = []
    if (data.error) throw new Error(cleanWebText(data.error.info))
    for (const item of (data.query?.pages ?? []).sort((a: ApiObject, b: ApiObject) => (a.index ?? 0) - (b.index ?? 0))) {
      const info = item.imageinfo?.[0], meta = info?.extmetadata ?? {}, audio = mediaUrl(info?.url)
      if (/pronunciation|wiktionary| language(?:\||$)/i.test(String(meta.Categories?.value ?? ''))) continue
      const rights = webLicense(meta.LicenseUrl?.value, includeBy)
      if (!info || !audio || !rights || (info.mediatype !== 'AUDIO' && !String(info.mime).startsWith('audio/')) || !String(item.title).startsWith('File:')) continue
      const name = String(item.title).slice(5)
      sounds.push(register(source, String(item.pageid), { title: cleanWebText(name, 512), description: cleanWebText(meta.ImageDescription?.value) || name,
        source: 'Wikimedia Commons', creator: cleanWebText(meta.Artist?.value, 512), ...rights,
        page: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name.replaceAll(' ', '_'))}`, filename: name,
        format: format(name), duration: duration(meta.Duration?.value), rendition: 'original', previewUrl: audio }, audio))
    }
    signal?.throwIfAborted()
    return { sounds, nextPage: typeof data.continue?.gsroffset === 'number' ? page + 1 : null }
  }
  if (source === 'nasa') {
    const url = new URL('https://images-api.nasa.gov/search')
    url.search = new URLSearchParams({ q: query.trim(), media_type: 'audio', page: String(page), page_size: '100' }).toString()
    const data = await json<ApiObject>(url, signal), sounds: WebSound[] = []
    for (const item of (data.collection?.items ?? []).slice(0, 100)) {
      const meta = item.data?.[0]
      if (!meta || typeof meta.nasa_id !== 'string' || meta.nasa_id.length > 240 || meta.media_type !== 'audio') continue
      if (/podcast|hwhap|\bepisode\b|\bep\d{2,}\b/i.test(`${meta.title} ${meta.nasa_id} ${(meta.keywords ?? []).join(' ')}`)) continue
      sounds.push(register(source, meta.nasa_id, { title: cleanWebText(meta.title, 512) || meta.nasa_id, description: cleanWebText(meta.description),
        source: 'NASA', creator: cleanWebText(meta.photographer || meta.secondary_creator || meta.center, 512) || 'NASA',
        license: 'NASA usage terms', licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
        page: `https://images.nasa.gov/details/${encodeURIComponent(meta.nasa_id)}`, filename: cleanWebText(meta.nasa_id, 240), format: '', duration: null, rendition: 'original' }))
    }
    signal?.throwIfAborted()
    return { sounds, nextPage: data.collection?.links?.some((link: ApiObject) => link.rel === 'next') ? page + 1 : null }
  }
  if (source === 'gbif') {
    const url = new URL('https://api.gbif.org/v1/occurrence/search')
    url.search = new URLSearchParams({ q: query.trim(), mediaType: 'Sound', limit: '100', offset: String((page - 1) * 100) }).toString()
    const data = await json<ApiObject>(url, signal), sounds: WebSound[] = []
    for (const item of (data.results ?? []).slice(0, 100)) {
      for (const media of (item.media ?? []).slice(0, 10)) {
        if (media.type !== 'Sound') continue
        // An occurrence's data license does not establish its audio media's license.
        const rights = webLicense(media.license, includeBy), audio = mediaUrl(media.identifier)
        if (!rights || !audio || !/^\d+$/.test(String(item.key))) continue
        const name = filename(audio, `GBIF-${item.key}`)
        sounds.push(register(source, `${item.key}:${audio}`, { title: cleanWebText(media.title || item.vernacularName || item.species || item.scientificName, 512) || name,
          description: cleanWebText([item.scientificName, item.behavior, item.locality, item.country, media.description].filter(Boolean).join(' · ')),
          source: 'GBIF', creator: cleanWebText(media.creator || media.rightsHolder || item.recordedBy, 512), ...rights,
          page: `https://www.gbif.org/occurrence/${item.key}`, filename: name, format: format(name), duration: null, rendition: 'original', previewUrl: audio }, audio))
      }
    }
    signal?.throwIfAborted()
    return { sounds, nextPage: data.endOfRecords === false ? page + 1 : null }
  }
  const url = new URL('https://archive.org/advancedsearch.php')
  const paths = ['publicdomain/zero/1.0/', 'publicdomain/mark/1.0/',
    ...(includeBy ? ['1.0', '2.0', '2.5', '3.0', '4.0'].map(version => `licenses/by/${version}/`) : [])]
  // Archive's Elasticsearch backend rejects leading-wildcard URL expressions.
  const licenses = '(' + paths.flatMap(path => ['http', 'https'].map(protocol =>
    `licenseurl:"${protocol}://creativecommons.org/${path}"`)).join(' OR ') + ')'
  url.search = new URLSearchParams({ q: `(${query.trim()}) AND mediatype:audio AND ${licenses}`, rows: '20', page: String(page), output: 'json' }).toString()
  for (const field of ['identifier', 'title', 'description', 'creator', 'licenseurl']) url.searchParams.append('fl[]', field)
  const data = await json<ApiObject>(url, signal), sounds: WebSound[] = []
  if (data.error) throw new Error(cleanWebText(data.error))
  for (const item of (data.response?.docs ?? []).slice(0, 20)) {
    if (typeof item.identifier !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(item.identifier)) continue
    const values = Array.isArray(item.licenseurl) ? item.licenseurl : [item.licenseurl]
    const rights = values.map((value: unknown) => webLicense(value, includeBy)).find(Boolean)
    if (!rights) continue
    sounds.push(register(source, item.identifier, { title: cleanWebText(item.title, 512) || item.identifier, description: cleanWebText(item.description),
      creator: cleanWebText(item.creator, 512), source: 'Archive.org', ...rights,
      page: `https://archive.org/details/${encodeURIComponent(item.identifier)}`, filename: item.identifier, format: '', duration: null, rendition: 'original' }))
  }
  signal?.throwIfAborted()
  return { sounds, nextPage: page * 20 < Number(data.response?.numFound) ? page + 1 : null }
}

export async function resolveWebMedia(record: TrustedWebSound, signal?: AbortSignal): Promise<string> {
  if (record.mediaUrl) return record.mediaUrl
  if (record.sound.provider === 'nasa') {
    const data = await json<ApiObject>(new URL(`https://images-api.nasa.gov/asset/${encodeURIComponent(record.remoteId)}`), signal)
    // NASA's asset API still advertises HTTP links; its media CDN supports HTTPS.
    const urls = (data.collection?.items ?? []).map((item: ApiObject) => mediaUrl(typeof item.href === 'string' ?
      item.href.replace(/^http:\/\/images-assets\.nasa\.gov\//, 'https://images-assets.nasa.gov/') : item.href))
      .filter((url: string | undefined) => url && /\.(wav|flac|aiff?|ogg|mp3|m4a)(?:\?|$)/i.test(url)) as string[]
    urls.sort((a, b) => Number(!/\.(wav|flac)(?:\?|$)/i.test(a)) - Number(!/\.(wav|flac)(?:\?|$)/i.test(b)))
    if (!urls.length) throw new Error('NASA did not provide a downloadable audio file for this item.')
    record.sound.filename = filename(urls[0], record.sound.filename); record.sound.format = format(record.sound.filename)
    return urls[0]
  }
  if (record.sound.provider === 'archive') {
    const data = await json<ApiObject>(new URL(`https://archive.org/metadata/${encodeURIComponent(record.remoteId)}`), signal)
    const files = (data.files ?? []).filter((file: ApiObject) => typeof file.name === 'string' &&
      !file.private && !file.name.split('/').some((part: string) => part === '..' || part === '.') &&
      /\.(wav|flac|aiff?|ogg|oga|mp3|m4a)$/i.test(file.name) && (!file.size || Number(file.size) <= 256 * 1024 * 1024)) as ApiObject[]
    files.sort((a, b) => Number(a.source !== 'original') - Number(b.source !== 'original') ||
      Number(!/\.(wav|flac|aiff?)$/i.test(a.name)) - Number(!/\.(wav|flac|aiff?)$/i.test(b.name)) || a.name.localeCompare(b.name))
    if (!files.length) throw new Error('Archive.org did not provide an audio file within the download size limit.')
    record.sound.filename = cleanWebText(files[0].name, 240); record.sound.format = format(files[0].name)
    return `https://archive.org/download/${encodeURIComponent(record.remoteId)}/${files[0].name.split('/').map(encodeURIComponent).join('/')}`
  }
  throw new Error('This result has no downloadable audio file.')
}
