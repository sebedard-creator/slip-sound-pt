import type { CatalogSoundRow, SortColumn, SortDir } from './catalog'
import type { TransferRegion } from './proTools'

export const SIMILARITY_DIMENSIONS = 512
export const SIMILARITY_SAMPLE_RATE = 48000
export const SIMILARITY_WINDOW_SECONDS = 10
export const SIMILARITY_FORMAT = 'clap-q8-c28f2883-excerpts-v1'

export type { CatalogScanProgress as SimilarityScanProgress } from './catalogScan'
import type { CatalogScanProgress as SimilarityScanProgress } from './catalogScan'

export interface SimilarityStatus {
  phase: 'idle' | 'download' | 'analyze' | 'paused' | 'search' | 'stopping'
  modelReady: boolean
  textModelReady?: boolean
  indexed: number
  // Current available logical sounds, distinct from a scan's historical checked count.
  libraryTotal?: number
  done: number
  total: number
  reused: number
  failed: number
  message: string
  scan?: SimilarityScanProgress
}

export interface SimilaritySettings {
  library: string | null
  status: SimilarityStatus | null
  error?: string
}

export interface SimilarityMatch { row: CatalogSoundRow; score: number; position?: number }
export const SIMILARITY_PAGE_SIZE = 100
export interface SimilarityPageRequest {
  session: string
  offset?: number
  edge?: 'start' | 'end'
  limit?: number
  sortBy?: SortColumn
  sortDir?: SortDir
  refresh?: boolean
}
export interface SimilarityPageInfo {
  session: string
  offset: number
  nextOffset: number
  total: number
  hasMore: boolean
}
export interface SimilarityReferenceStatus { available: boolean; message: string }
export interface SimilaritySearch {
  matches: SimilarityMatch[]
  page?: SimilarityPageInfo
}
export interface SimilarityResultPage extends SimilaritySearch { page: SimilarityPageInfo }

export interface SimilarityRegionRequest { id: number; path: string; region: TransferRegion }

export function validateSimilarityRegion(value: unknown): TransferRegion {
  const region = value as Partial<TransferRegion> | null
  if (!region || typeof region.start !== 'number' || typeof region.end !== 'number' ||
      !Number.isFinite(region.start) || !Number.isFinite(region.end) || region.start < 0 ||
      region.end <= region.start || !Number.isSafeInteger(Math.ceil(region.end * SIMILARITY_SAMPLE_RATE)))
    throw new Error('Select a valid audio region with an end after its start.')
  return { start: region.start, end: region.end }
}

export function similarityRegionRequest(value: unknown): SimilarityRegionRequest {
  const request = value as Partial<SimilarityRegionRequest> | null
  if (!request || !Number.isSafeInteger(request.id) || request.id! <= 0 ||
      typeof request.path !== 'string' || !request.path || request.path.length > 4096 || request.path.includes('\0'))
    throw new Error('Select a local reference sound and an audio region.')
  return { id: request.id!, path: request.path, region: validateSimilarityRegion(request.region) }
}
