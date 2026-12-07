import type { CatalogScanProgress } from './catalogScan'

export const MAX_WAVEFORM_CHANNELS = 8
export type WaveformResolution = 'overview' | 'detail'

export interface WaveformPeaks {
  channels: Float32Array[]
  sourceChannels: number
  duration: number | null
}
export type WaveformPreparationOutcome = 'generated' | 'reused'

export interface WaveformPreparationStatus {
  phase: 'idle' | 'running' | 'stopping'
  library: string
  scan?: CatalogScanProgress
  currentFile?: string
  message: string
}

export interface WaveformPreparationSettings {
  library: string | null
  online: boolean
  status: WaveformPreparationStatus | null
}
