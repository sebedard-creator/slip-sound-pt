import { processingSampleRate } from './varispeed'

export interface SourceSyncPoint { sample: number; sampleRate: number }

export function validateSyncPoint(point: SourceSyncPoint): void {
  if (!point || !Number.isSafeInteger(point.sample) || point.sample < 0 ||
    !Number.isSafeInteger(point.sampleRate) || point.sampleRate < 1)
    throw new Error('Invalid saved Sync Point.')
}

// Placement metadata only: changing this offset must never change rendered media identity.
export function syncPointOutputOffset(point: SourceSyncPoint, sourceRate: number, start: number,
  end: number, outputRate: number, speed: number, handles: boolean, preservePitch = false): number {
  validateSyncPoint(point)
  if (point.sampleRate !== sourceRate) throw new Error('The Sync Point source rate changed. Update the library and set the point again.')
  if (point.sample < start || point.sample > end) throw new Error('The saved Sync Point is outside the selected audio. Adjust the selection or remove the point.')
  const scale = outputRate / processingSampleRate(speed, sourceRate, preservePitch)
  const offset = handles ? Math.round(point.sample * scale) - Math.round(start * scale) : Math.round((point.sample - start) * scale)
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid rendered Sync Point offset.')
  return offset
}
