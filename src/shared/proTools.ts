import type { MediaNameFields } from './mediaNaming'
import type { WebMediaOrigin } from './webSounds'
import type { SourceSyncPoint } from './syncPoint'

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
  // Backend-owned saved alignment point; excluded from the renderer's QuickSpotRequest.
  syncPoint?: SourceSyncPoint
  sourcePath: string
  expectedChannels?: number
  // Backend-only permission to adapt an actual 5.0 source for a 5.1 destination.
  padLfe?: boolean
  // Backend-owned filename preference; never changes rendered media identity.
  asciiFilenames?: boolean
  varispeed?: number
  preservePitch?: boolean
  clipGainDb?: number
  verb?: import('../shared/verb').Verb
  phat?: boolean
  sumToMono?: boolean
  preserveHandles?: boolean
  naming?: MediaNameFields
  origin?: WebMediaOrigin
  profile: SessionAudioProfile
  region: TransferRegion | null
  // Placement prototype. A BWF reference is in output-rate samples since midnight.
  spot?: { timeReference: number; track: string }
}

export type QuickSpotRequest = Pick<
  ProToolsTransferRequest,
  'sourcePath' | 'region' | 'varispeed' | 'preservePitch' | 'clipGainDb' | 'phat' | 'verb' | 'sumToMono' | 'preserveHandles'
> & { webSoundId?: string }

export type QuickSpotSequenceRequest = Pick<QuickSpotRequest,
  'varispeed' | 'preservePitch' | 'clipGainDb' | 'phat' | 'verb' | 'sumToMono' | 'preserveHandles'> & {
  catalogFolder: string
  selection: { id: number; path: string }[]
  sortBy?: string
  sortDir?: string
  shuffleSeed?: number
  preserveSelectionOrder?: boolean
}

// Internal handoff context: locations stay in exact session-rate samples.
export interface ProToolsSequenceCursor {
  position: string
  previous?: { start: string; end: string }
}

export interface ProToolsTransfer {
  // Per-invocation placement only; never persisted as part of rendered media identity.
  syncOffsetFrames?: number
  id: string
  // Shared session registry directory; id identifies this transfer within its database.
  folder: string
  files: { path: string; channels: number; channelMask: number; bytes: number; sha256: string }[]
  sourceSampleRate: number
  sourceChannels: number
  sourceChannelMask: number
  sourceIdentity: { bytes: number; sha256: string }
  startSample: number
  endSample: number | null
  outputFrames: number
  clipRegion?: { startFrame: number; endFrame: number }
  profile: SessionAudioProfile
  spot?: ProToolsTransferRequest['spot']
}

export interface ProToolsTarget {
  sessionPath?: string
  // Spot references persistent session media, including through modern Add Audio.
  requiresPersistentSource?: boolean
  sampleRate: number
  bitDepth: SessionAudioProfile['bitDepth']
  name: string | null
  channels: number | null
  position: string | null
  selectionEnd?: string | null
  token: string
}

export function needsProToolsLfePadding(sourceChannels: number | null | undefined, targetChannels: number, sumToMono = false): boolean {
  return sourceChannels === 5 && targetChannels === 6 && !sumToMono
}

export function proToolsChannelsCompatible(sourceChannels: number | null | undefined, targetChannels: number, sumToMono = false): boolean {
  const outputChannels = sumToMono ? 1 : sourceChannels
  return outputChannels == null || targetChannels === 1 || outputChannels === targetChannels ||
    needsProToolsLfePadding(sourceChannels, targetChannels, sumToMono)
}

// Timeline locations stay strings; only a validated relative length becomes a number.
export function proToolsFillFrames(
  target: Pick<ProToolsTarget, 'position' | 'selectionEnd'>
): number | undefined {
  if (target.selectionEnd === undefined || target.selectionEnd === null) return undefined
  if (!target.position || !/^\d+$/.test(target.position) || !/^\d+$/.test(target.selectionEnd)) {
    throw new Error('Choose a valid edit cursor or time selection in Pro Tools.')
  }
  const length = BigInt(target.selectionEnd) - BigInt(target.position)
  if (length < 0n || length > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error('Invalid Pro Tools selection length.')
  return length > 0n ? Number(length) : undefined
}

export interface ProToolsPlacement {
  message?: string
  error?: string
  retryable: boolean
  cancelled?: boolean
}

export interface ProToolsSequencePlacement extends ProToolsPlacement {
  completed: number
  total: number
  failedSourcePath?: string
}

export function isConfirmedPlacement(placement?: ProToolsPlacement): boolean {
  return !!placement?.message && !placement.error && !placement.retryable && !placement.cancelled
}

export interface ProToolsProgressUpdate {
  phase: 'target' | 'source' | 'render' | 'verify' | 'publish' | 'place' | 'done' | 'cancelling'
  message: string
  completed?: number
  total?: number
  unit?: 'bytes' | 'seconds' | 'channels'
}

export interface ProToolsProgress extends ProToolsProgressUpdate {
  operationId: string
  canCancel: boolean
}
