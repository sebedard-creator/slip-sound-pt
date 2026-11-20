export interface MediaIdentity {
  bytes: number
  sha256: string
}
export interface MediaIdentityOptions {
  signal?: AbortSignal
  onProgress?: (completed: number, total: number) => void
}
export function readMediaIdentity(path: string, options?: MediaIdentityOptions): Promise<MediaIdentity>
export function assertMediaIdentity(path: string, expected: MediaIdentity, options?: MediaIdentityOptions): Promise<MediaIdentity>
export function assertImportedWaveIdentity(path: string, expected: MediaIdentity, options?: MediaIdentityOptions): Promise<MediaIdentity>
export function copyUniqueMedia(source: string, folder: string, expected: MediaIdentity): Promise<MediaIdentity & { path: string }>
