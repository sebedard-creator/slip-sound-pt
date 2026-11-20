export const MAX_WAVEFORM_CHANNELS = 8
export type WaveformResolution = 'overview' | 'detail'

export interface WaveformPeaks {
  channels: Float32Array[]
  sourceChannels: number
  duration: number | null
}
