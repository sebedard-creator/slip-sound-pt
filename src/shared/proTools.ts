import type { ProcessingSettings } from './processing'

export const SESSION_SAMPLE_RATES = [44100, 48000, 88200, 96000, 176400, 192000] as const
export const SESSION_BIT_DEPTHS = [16, 24, 32] as const

export interface SessionAudioProfile {
  sampleRate: number
  bitDepth: 16 | 24 | 32
  channels: 'interleaved' | 'split-mono'
}

export interface TransferRegion {
  start: number
  end: number
}

export interface ProToolsTransferRequest {
  sourcePath: string
  profile: SessionAudioProfile
  region: TransferRegion | null
  // Placement prototype. A BWF reference is in output-rate samples since midnight.
  spot?: { timeReference: number; track: string }
}

export type QuickSpotRequest = Pick<ProToolsTransferRequest, 'sourcePath' | 'region'> & {
  processing?: ProcessingSettings
  excludeFades?: boolean
}

export interface ProToolsTransfer {
  id: string
  folder: string
  files: { path: string; channels: number; channelMask: number; bytes: number }[]
  sourceSampleRate: number
  sourceChannels: number
  sourceChannelMask: number
  startSample: number
  endSample: number | null
  outputFrames: number
  profile: SessionAudioProfile
  spot?: ProToolsTransferRequest['spot']
}

export interface ProToolsTarget {
  sessionPath?: string
  // Legacy Spot references the rendered WAV instead of copying it into the session.
  requiresPersistentSource?: boolean
  sampleRate: number
  bitDepth: SessionAudioProfile['bitDepth']
  name: string | null
  channels: number | null
  position: string | null
  token: string
}

export interface ProToolsPlacement {
  message?: string
  error?: string
  retryable: boolean
}
