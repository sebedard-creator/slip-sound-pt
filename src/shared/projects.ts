export const PROJECT_SAMPLE_RATES = [44100, 48000, 88200, 96000, 176400, 192000] as const

export interface ProjectSettings {
  name: string
  catalog: string
  destination: string
  format: 'wav' | 'ogg'
  sampleRate: number
  bitDepth: 16 | 24 | 32
  presetId: string
  sessionPath: string
}

export interface SoundProject extends ProjectSettings {
  id: string
}

export interface ProjectList {
  projects: SoundProject[]
  lastId?: string
}
