import type { SourceSyncPoint } from './syncPoint'

export type SortColumn = 'filename' | 'description' | 'library' | 'source' | 'category' |
  'duration' | 'popularity' | 'channels' | 'sample_rate' | 'filesize'
export type SortDir = 'asc' | 'desc'

export interface CatalogCounts {
  physicalFiles: number
  sounds: number
  availablePhysicalFiles: number
  availableSounds: number
}

export interface CatalogView {
  folder: string
  count: number
  online: boolean
  scan?: ScanResult
}

export interface CatalogEntry {
  folder: string
  openedAt: number
}

export interface ScanResult {
  fileCount: number
  durationMs: number
  complete: boolean
  errors: number
  stopped?: boolean
}

// Shared table/preview transport for local catalogs and managed Internet media.
export interface CatalogSoundRow {
  syncPoint?: SourceSyncPoint
  id: number
  path: string
  filename: string
  popularity: number
  duration: number | null
  channels: number | null
  sample_rate: number | null
  filesize: number | null
  category: string
  subcategory: string | null
  confidence: number
  matched_terms: string[]
  category_manual: boolean
  metadata?: Pick<MediaMetadata, 'description' | 'library' | 'source'> & {
    bwf?: Pick<NonNullable<MediaMetadata['bwf']>, 'description'>
  }
  missing?: boolean
}

export interface MediaMetadata {
  description?: string
  splitChannels?: number
  channelLayout?: string[]
  library?: string
  source?: string
  category?: string
  subcategory?: string
  bwf?: {
    description: string
    originator: string
    originatorReference: string
    originationDate: string
    originationTime: string
    timeReference: string
    version: number
    codingHistory: string
    umid?: string
    loudness?: {
      integrated: number | null
      range: number | null
      maxTruePeak: number | null
      maxMomentary: number | null
      maxShortTerm: number | null
    }
  }
  ixml?: {
    project: string
    scene: string
    take: string
    note: string
    tape: string
    catId: string
    tracks: string[]
  }
  ucs?: { catId: string; category: string; subcategory: string }
}

// The displayed description may come from Soundminer rather than the physical BWF header.
// Nullish fallback preserves an explicitly cleared canonical description.
export function mediaDescription(metadata?: {
  description?: string
  bwf?: { description?: string }
}): string {
  return metadata?.description ?? metadata?.bwf?.description ?? ''
}
