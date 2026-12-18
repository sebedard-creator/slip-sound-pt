export interface TimeStretchRender {
  ffmpeg: string
  decodeArgs: string[]
  encodeArgs: string[]
  sampleRate: number
  channels: number
  rate: number
  verb?: import('../shared/verb').Verb
  phat?: boolean
  expectedInputFrames?: number
  outputFrames?: number
}

export const TIME_STRETCH_ENGINE = 'signalsmith-1.3.2-stream-v1'
