export interface LibraryUpdateProgress {
  root: string
  identity: string
  metadataVersion: number
  token: string
  stage: 'discover' | 'index' | 'finalize' | 'complete'
  total: number
  done: number
  added: number
  updated: number
  unchanged: number
  failed: number
  errors: number
  foldersDone: number
  foldersRemaining: number
  durationMs: number
  lastError?: string
}

export interface LibraryUpdateStatus {
  library: string
  phase: 'idle' | 'discovering' | 'indexing' | 'finalizing' | 'stopping'
  progress?: LibraryUpdateProgress
  currentPath?: string
  message: string
}

export interface LibraryUpdateSettings {
  library: string | null
  online: boolean
  offlineReason?: string | null
  status: LibraryUpdateStatus | null
}
