import type { CatalogSoundRow } from './catalog'

export const WEB_SOURCES = [
  { id: 'openverse', label: 'Openverse' }, { id: 'commons', label: 'Wikimedia Commons' },
  { id: 'archive', label: 'Archive.org' }, { id: 'nasa', label: 'NASA' }, { id: 'gbif', label: 'GBIF' },
  { id: 'freesound', label: 'Freesound' }
] as const
export type WebSoundSource = (typeof WEB_SOURCES)[number]['id']
export const INTERNET_LIBRARY = '@internet'

export interface WebSound {
  id: string
  title: string
  description: string
  license: 'CC0' | 'CC BY' | 'Public domain' | 'NASA usage terms'
  licenseUrl: string
  creator: string
  source: string
  provider: WebSoundSource
  page: string
  filename: string
  format: string
  duration: number | null
  channels?: number
  rendition: 'original' | 'preview'
  previewUrl?: string
}

export interface WebSoundPage { sounds: WebSound[]; nextPage: number | null; warnings?: string[] }
export interface WebAudioAsset { sound: WebSound; row: CatalogSoundRow }
export interface WebDownloadProgress { requestId: string; completed: number; total?: number; message: string }
export interface WebMediaOrigin {
  title: string
  creator: string
  source: string
  page: string
  license: WebSound['license']
  licenseUrl: string
  mediaUrl: string
  rendition: WebSound['rendition']
}
