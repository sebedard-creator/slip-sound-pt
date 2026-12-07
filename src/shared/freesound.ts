export const FREESOUND_KEYS_URL = 'https://freesound.org/apiv2/apply/'
export const FREESOUND_REDIRECT_URI = 'https://freesound.org/home/app_permissions/permission_granted/'

// Safe UI state only. Stored keys, access tokens and refresh tokens never cross IPC.
export interface FreesoundStatus {
  hasKey: boolean
  keyValidated: boolean
  validatedAt?: number
  clientId: string
  connected: boolean
  username?: string
  connecting: boolean
  secureStorage: boolean
  error?: string
}
