export type WebSoundSource = 'openverse' | 'commons'

export interface WebSound {
  id: string
  title: string
  license: 'CC0' | 'CC BY'
  source: string
  page: string
  previewUrl?: string
}

export interface WebSoundPage {
  sounds: WebSound[]
  nextPage: number | null
}
