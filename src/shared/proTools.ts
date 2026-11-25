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
  expectedChannels?: number
  varispeed?: number
  sumToMono?: boolean
  preserveHandles?: boolean
  profile: SessionAudioProfile
  region: TransferRegion | null
  // Placement prototype. A BWF reference is in output-rate samples since midnight.
  spot?: { timeReference: number; track: string }
}

export type QuickSpotRequest = Pick<
  ProToolsTransferRequest,
  'sourcePath' | 'region' | 'varispeed' | 'sumToMono' | 'preserveHandles'
>

export interface ProToolsTransfer {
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
