import type { CatalogSoundRow } from './catalog'
import type { CatalogScanProgress } from './catalogScan'

export const MAX_DUPLICATE_PAGE_SIZE = 100
export const MAX_DUPLICATE_SELECTION = 100000
export const DUPLICATE_TRASH_BATCH_SIZE = 100

export interface DuplicateStatus {
  library: string
  session: string
  phase: 'idle' | 'scan' | 'review' | 'stopping' | 'trash'
  selection?: { done: number; total: number }
  trashProgress?: {
    stage: 'prepare' | 'confirm' | 'recheck' | 'verify' | 'move'
    done: number
    total: number
  }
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
  modifiedAt?: number
}

export interface DuplicateDefaults {
  session: string
  selected: { id: number; group: string }[]
  keepers: { id: number; group: string; modifiedAt: number }[]
  skippedGroups: number
  limited: boolean
  cancelled: boolean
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
  movedIds?: number[]
  failed: string[]
}
