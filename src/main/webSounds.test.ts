import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanWebText, isWebSoundPage, resolveWebMedia, searchWebSounds, trustedWebSound, webLicense } from './webSounds'

const fetcher = vi.fn<typeof fetch>()
const credentials = vi.hoisted(() => ({ ready: false, connected: false, search: vi.fn() }))
vi.mock('./freesoundAuth', () => ({
  freesoundStatus: async () => ({ keyValidated: credentials.ready, secureStorage: true, connected: credentials.connected }),
  searchFreesound: credentials.search
}))
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
beforeEach(() => { fetcher.mockReset(); credentials.search.mockReset(); credentials.ready = false; credentials.connected = false; vi.stubGlobal('fetch', fetcher) })
afterEach(() => vi.unstubAllGlobals())
const cc0 = 'https://creativecommons.org/publicdomain/zero/1.0/'

it('searches Openverse anonymously and labels freely downloadable Freesound previews accurately', async () => {
  fetcher.mockResolvedValue(reply({ page_count: 2, results: [
    { id: '11111111-1111-1111-1111-111111111111', title: 'Rain', creator: 'Recorder', source: 'freesound', license_url: cc0,
      filetype: 'mp3', duration: 2500, url: 'https://cdn.freesound.org/previews/1/one-hq.mp3' },
    { id: '22222222-2222-2222-2222-222222222222', license_url: 'https://creativecommons.org/licenses/by-nc/4.0/', url: 'https://cdn.freesound.org/previews/2/two.mp3' }
  ] }))
  const result = await searchWebSounds('openverse', 'rain', false, 1)
  expect(result.nextPage).toBe(2)
  expect(result.sounds).toHaveLength(1)
  expect(result.sounds[0]).toMatchObject({ title: 'Rain', license: 'CC0', creator: 'Recorder', duration: 2.5, rendition: 'preview', format: 'MP3' })
  expect(result.sounds[0].id).toMatch(/^[a-f0-9]{64}$/)
  expect(trustedWebSound(result.sounds[0].id).mediaUrl).toContain('one-hq.mp3')
  const [url, options] = fetcher.mock.calls[0]
  expect(String(url)).toContain('license=cc0')
  expect(new Headers(options?.headers).has('Authorization')).toBe(false)
})

it('normalizes Commons metadata and paginates without category continuation truncating the search', async () => {
  fetcher.mockResolvedValue(reply({ continue: { gsroffset: 20 }, query: { pages: [
    { pageid: 10, title: 'File:Rain.ogg', imageinfo: [{ mediatype: 'AUDIO', url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Rain.ogg',
      extmetadata: { LicenseUrl: { value: cc0 }, Artist: { value: '<a>Jane &amp; John</a>' }, ImageDescription: { value: '<p>Rain &amp; wind</p>' } } }] },
    { pageid: 11, title: 'File:Language.ogg', imageinfo: [{ mediatype: 'AUDIO', url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Language.ogg',
      extmetadata: { LicenseUrl: { value: cc0 }, Categories: { value: 'Pronunciation of words relating to rain' } } }] }
  ] } }))
  const result = await searchWebSounds('commons', 'rain', false, 1)
  expect(result.sounds).toHaveLength(1)
  expect(result.sounds[0]).toMatchObject({ creator: 'Jane & John', description: 'Rain & wind', rendition: 'original' })
  expect(result.nextPage).toBe(2)
  expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('prop')).toBe('imageinfo')
})

it('adds keyless NASA mission audio without mislabeling its usage terms as Creative Commons', async () => {
  fetcher.mockResolvedValueOnce(reply({ collection: { links: [{ rel: 'next' }], items: [
    { data: [{ nasa_id: 'launch', title: 'Launch communications', media_type: 'audio', center: 'JSC' }] },
    { data: [{ nasa_id: 'Ep400', title: 'HWHAP podcast', media_type: 'audio' }] }
  ] } })).mockResolvedValueOnce(reply({ collection: { items: [
    { href: 'http://images-assets.nasa.gov/audio/launch/launch.mp3' }, { href: 'http://images-assets.nasa.gov/audio/launch/launch.wav' },
    { href: 'http://images-assets.nasa.gov.evil/audio/launch/evil.wav' }
  ] } }))
  const result = await searchWebSounds('nasa', 'launch', false, 1)
  expect(result.sounds).toHaveLength(1)
  expect(result.sounds[0].license).toBe('NASA usage terms')
  expect(await resolveWebMedia(trustedWebSound(result.sounds[0].id))).toBe('https://images-assets.nasa.gov/audio/launch/launch.wav')
  expect(result.sounds[0].filename).toBe('launch.wav')
  expect(String(fetcher.mock.calls[0][0])).not.toMatch(/api_key|token|wskey/)
})

it('uses media licenses for GBIF rather than the occurrence data license', async () => {
  const media = (license?: string): unknown => ({ type: 'Sound', identifier: 'https://cdn.example.org/bird.wav', creator: 'Naturalist', license })
  fetcher.mockImplementation(async () => reply({ endOfRecords: false, results: [
    { key: 1, license: cc0, species: 'Bird', media: [media('https://creativecommons.org/licenses/by-nc/4.0/')] },
    { key: 2, license: cc0, species: 'Bird', media: [media()] },
    { key: 3, species: 'Bird', media: [media('https://creativecommons.org/licenses/by/4.0/')] }
  ] }))
  expect((await searchWebSounds('gbif', 'bird', false, 1)).sounds).toEqual([])
  const result = await searchWebSounds('gbif', 'bird', true, 1)
  expect(result.sounds).toHaveLength(1)
  expect(result.sounds[0].page).toBe('https://www.gbif.org/occurrence/3')
  expect(result.nextPage).toBe(2)
})

it('searches Archive with supported quoted license URLs and resolves an explicit original audio file', async () => {
  fetcher.mockResolvedValueOnce(reply({ response: { numFound: 30, docs: [{ identifier: 'rain-clip', title: 'Rain collection', creator: ['Recorder'], licenseurl: cc0 }] } }))
    .mockResolvedValueOnce(reply({ files: [
      { name: '../outside.wav', source: 'original' }, { name: 'private.wav', private: true },
      { name: 'derived.mp3', source: 'derivative' }, { name: 'rain original.wav', source: 'original', size: '1234' }
    ] }))
  const result = await searchWebSounds('archive', 'rain', false, 1)
  expect(result.nextPage).toBe(2)
  const query = new URL(String(fetcher.mock.calls[0][0])).searchParams.get('q')!
  expect(query).toContain('licenseurl:"http://creativecommons.org/publicdomain/zero/1.0/"')
  expect(query).not.toContain('licenseurl:*')
  expect(await resolveWebMedia(trustedWebSound(result.sounds[0].id))).toBe('https://archive.org/download/rain-clip/rain%20original.wav')
  expect(result.sounds[0].filename).toBe('rain original.wav')
})

it('surfaces Archive backend errors and provider throttling instead of showing false empty results', async () => {
  fetcher.mockResolvedValueOnce(reply({ error: 'BACKEND_ERROR' })).mockResolvedValueOnce(reply({}, 429))
  await expect(searchWebSounds('archive', 'rain', true, 1)).rejects.toThrow('BACKEND_ERROR')
  await expect(searchWebSounds('openverse', 'rain', true, 1)).rejects.toThrow('Search limit')
})

it('rejects unsupported licenses, forged page hosts, unregistered results and invalid queries', async () => {
  for (const value of ['https://creativecommons.org/licenses/by-nc/4.0/', 'https://creativecommons.org/licenses/by-sa/4.0/',
    'https://creativecommons.org/licenses/by/999/', 'https://creativecommons.org.evil/licenses/by/4.0/']) expect(webLicense(value, true)).toBeUndefined()
  expect(webLicense('http://creativecommons.org/licenses/by/4.0/', true)).toMatchObject({ license: 'CC BY' })
  expect(webLicense('http://creativecommons.org/licenses/by/4.0/', false)).toBeUndefined()
  expect(isWebSoundPage('https://archive.org.evil/details/item')).toBe(false)
  expect(isWebSoundPage('file:///audio.wav')).toBe(false)
  expect(() => trustedWebSound('f'.repeat(64))).toThrow('expired')
  await expect(searchWebSounds('unsupported' as never, 'rain', false, 1)).rejects.toThrow('Choose a source')
  await expect(searchWebSounds('openverse', '', false, 1)).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
  expect(cleanWebText('<p>For&#234;t &amp; vent</p>')).toBe('Forêt & vent')
})

it('blocks Freesound until key validation, then normalizes HQ previews with correct rights and quality', async () => {
  await expect(searchWebSounds('freesound', 'wind', true, 1)).rejects.toThrow('Validate your Freesound API key')
  expect(credentials.search).not.toHaveBeenCalled()
  credentials.ready = true
  credentials.search.mockResolvedValue({ next: 'https://freesound.org/apiv2/search/?page=2', results: [
    { id: 123, name: 'Wind.wav', description: '<p>Forest wind</p>', username: 'recorder', duration: 12.5, channels: 2,
      url: 'https://freesound.org/people/recorder/sounds/123/', license: cc0, type: 'wav',
      previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/123-hq.mp3' } },
    { id: 124, name: 'Restricted.wav', url: 'https://freesound.org/people/recorder/sounds/124/',
      license: 'https://creativecommons.org/licenses/by-nc/4.0/', previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/124.mp3' } }
  ] })
  const result = await searchWebSounds('freesound', 'wind', true, 1)
  expect(result.sounds).toHaveLength(1)
  expect(result.sounds[0]).toMatchObject({ provider: 'freesound', source: 'Freesound', format: 'MP3', rendition: 'preview', duration: 12.5,
    creator: 'recorder', description: 'Forest wind', license: 'CC0' })
  expect(await resolveWebMedia(trustedWebSound(result.sounds[0].id))).toContain('123-hq.mp3')
  expect(result.nextPage).toBe(2)
  const params = credentials.search.mock.calls[0][0] as URLSearchParams
  expect(params.get('filter')).toContain('Attribution')
  expect(params.get('fields')).toContain('previews')
})

it('selects the fixed original endpoint only with an OAuth connection and retains original format/name', async () => {
  credentials.ready = true; credentials.connected = true
  credentials.search.mockResolvedValue({ next: null, results: [
    { id: 321, name: 'Native wind.wav', username: 'recorder', license: cc0, type: 'wav', channels: 5,
      url: 'https://freesound.org/people/recorder/sounds/321/', previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/0/321.mp3' } }
  ] })
  const result = await searchWebSounds('freesound', 'wind', true, 1)
  expect(result.sounds[0]).toMatchObject({ filename: 'Native wind.wav', format: 'WAV', channels: 5, rendition: 'original' })
  expect(await resolveWebMedia(trustedWebSound(result.sounds[0].id))).toBe('https://freesound.org/apiv2/sounds/321/download/')
  expect(isWebSoundPage(result.sounds[0].page)).toBe(true)
  expect(isWebSoundPage('https://freesound.org.evil/people/recorder/sounds/321/')).toBe(false)
})
