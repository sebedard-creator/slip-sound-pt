import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { sourceIdentity } from './indexer'

const run = promisify(execFile)

export function parseVolumeUUID(plist: string): string | undefined {
  const uuid = /<key>VolumeUUID<\/key>\s*<string>([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})<\/string>/i.exec(plist)?.[1]
  return uuid && !/^0{8}-(?:0000-){3}0{12}$/.test(uuid) ? uuid.toUpperCase() : undefined
}

// Only at catalog open/reconnect. Never spawn diskutil per file or in the availability poll.
export async function mountedVolume(folder: string): Promise<{ uuid: string; identity: string } | undefined> {
  const mount = /^\/Volumes\/[^/]+/.exec(folder)?.[0]
  if (process.platform !== 'darwin' || !mount) return
  const inspect = async () => {
    const before = await sourceIdentity(folder)
    const root = await stat(mount, { bigint: true })
    if (root.dev !== before.device || root.dev === (await stat('/Volumes', { bigint: true })).dev) return
    const { stdout } = await run('/usr/sbin/diskutil', ['info', '-plist', mount], { timeout: 3000 })
    const uuid = parseVolumeUUID(stdout)
    if (uuid && (await sourceIdentity(folder)).key === before.key) return { uuid, identity: before.key }
    return undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([inspect(), new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 4000)
    })])
  } catch {
    // A disconnected or unsupported volume must not prevent browsing the local catalog.
    return undefined
  } finally { clearTimeout(timer) }
}
