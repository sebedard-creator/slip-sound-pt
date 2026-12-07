export interface CatalogScanProgress {
  cursor: number
  upperId: number
  done: number
  total: number
  reused: number
  failed: number
  complete: boolean
  lastError?: string
}
