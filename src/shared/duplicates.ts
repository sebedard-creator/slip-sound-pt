import type { CatalogSoundRow } from './catalog'
import type { CatalogScanProgress } from './catalogScan'

export interface DuplicateStatus {
  library: string
  session: string
  phase: 'idle' | 'scan' | 'stopping' | 'trash'
  scan?: CatalogScanProgress
  currentFile?: string
  message: string
}
export interface DuplicateSettings {
  library: string | null
  online: boolean
  status: DuplicateStatus | null
}
export interface DuplicateGroup {
  key: string
  count: number
  channels: number
  sampleRate: number
  frames: number
}
export interface DuplicateGroups {
  groups: DuplicateGroup[]
  total: number
  offset: number
}
export interface DuplicateMember {
  row: CatalogSoundRow
  paths: string[]
}
export interface DuplicateMembers {
  members: DuplicateMember[]
  total: number
  offset: number
}
export interface DuplicateTrashRequest {
  session: string
  ids: number[]
}
export interface DuplicateTrashPlan {
  sounds: number
  files: number
  paths: string[]
  keepers: string[]
}
export interface DuplicateTrashResult {
  cancelled: boolean
  moved: number
  movedPaths: string[]
  failed: string[]
}
