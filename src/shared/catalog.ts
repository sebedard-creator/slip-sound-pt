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
}

export interface MediaMetadata {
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
