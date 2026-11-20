export const PREVIEW_CHUNK_SECONDS = 4
export const PREVIEW_PADDING_SECONDS = 0.02
export const MAX_PREVIEW_SECONDS = PREVIEW_CHUNK_SECONDS + 2 * PREVIEW_PADDING_SECONDS
export const MAX_PREVIEW_BYTES = 128 * 1024 * 1024
export const PREVIEW_HEADER_BYTES = 24

export interface PreviewAudioInfo {
  channels: number
  sampleRate: number
  duration: number | null
  version: string
}

export interface PreviewOnset {
  position: number | null
  // End of inspected source audio; an absent onset means verified EOF here.
  end: number
}
