import type { CatalogSoundRow, SortColumn, SortDir } from './catalog'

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
