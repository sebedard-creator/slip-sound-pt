import type { DatabaseSync } from 'node:sqlite'
import { basename, dirname, join, relative, sep } from 'node:path'
import { indexedSourceVersion } from './audioSource'

type Part = { path: string; file_key: string }
type Saved = { path: string; stamp: string }
const channels = ['l', 'r', 'c', 'lfe', 'ls', 'rs']
const channel = (path: string): number => channels.indexOf(path.split('.').at(-2)?.toLowerCase() ?? '')

// A device number is a mount detail. Accept an old stamp only if we can reproduce
// its complete hash using today's indexed file keys, in the original channel order.
export class SimilarityRelink {
  private devices = new Set<string>()
  private members
  private lookup
  constructor(catalog: DatabaseSync, index: DatabaseSync, private root: string, private device: string,
    cacheIdentity?: string, recoverLegacy = process.platform === 'darwin') {
    this.members = catalog.prepare(`SELECT s.path,s.file_key FROM sound_members m
      JOIN sounds s ON s.path=m.path WHERE m.primary_path=? AND coalesce(s.missing,0)=0`)
    this.lookup = catalog.prepare(`SELECT s.path,s.file_key,g.version FROM sounds s
      LEFT JOIN sound_groups g ON g.primary_path=s.path WHERE s.id=? AND coalesce(s.missing,0)=0
      AND NOT EXISTS(SELECT 1 FROM sound_members m WHERE m.path=s.path)`)
    const history = index.prepare("SELECT value FROM settings WHERE key='signature-devices'").get()?.value
    this.devices.add(device)
    for (const value of [cacheIdentity?.split(':')[0], ...String(history ?? '').split(',').slice(0, 16)])
      if (value && /^\d+$/.test(value)) this.devices.add(value)

    if (catalog.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get()) {
      const waveform = catalog.prepare("SELECT value FROM settings WHERE key='waveform-source'").get()?.value
      if (typeof waveform === 'string') {
        try {
          const prior = JSON.parse(waveform)?.[1]?.split(':')[0]
          if (prior && /^\d+$/.test(prior)) this.devices.add(prior)
        } catch { /* A damaged waveform preference cannot invalidate signatures. */ }
      }
    }

    // Old versions stored only the hash. Probe a bounded sample, never the whole
    // library. A candidate number is just a hint; every signature is checked again.
    if (recoverLegacy && /^\d+$/.test(device)) {
      const last = Number(index.prepare('SELECT max(id) AS n FROM signatures').get()?.n ?? 0)
      const sample = index.prepare('SELECT id,path,stamp FROM signatures WHERE id>=? ORDER BY id LIMIT 1')
      let attempts = 0
      const seen = new Set<number>()
      for (let i = 0; last && i <= 32 && attempts < 5; i++) {
        const saved = sample.get(Math.floor(last * i / 32)) as (Saved & { id: number }) | undefined
        if (!saved || seen.has(saved.id)) continue
        seen.add(saved.id)
        const sound = this.sound(saved.id)
        if (!sound) continue
        const parts = this.parts(sound.path, sound.file_key, sound.version, saved.path)
        if (!parts || this.matches(parts, saved.stamp)) continue
        attempts++
        const base = Math.floor(Number(device) / 4096) * 4096
        probe: for (const start of new Set([base, 0x01000000, 0x03000000])) {
          for (let minor = 0; minor < (start === base ? 4096 : 512); minor++) {
            const prior = String(start + minor)
            if (indexedSourceVersion(parts, prior) === saved.stamp) {
              this.devices.add(prior)
              break probe
            }
          }
        }
      }
    }
    const values = [...this.devices].slice(0, 16).join(',')
    if (history !== values) index.prepare("INSERT OR REPLACE INTO settings VALUES('signature-devices',?)").run(values)
  }

  private sound(id: number) {
    return this.lookup.get(id) as (Part & { version: string | null }) | undefined
  }

  private parts(path: string, key: string, split: string | null, oldPath: string): Part[] | undefined {
    if (!key) return
    if (oldPath !== path) {
      const suffix = relative(this.root, path)
      if (!suffix || suffix.startsWith('..' + sep) || !oldPath.endsWith(sep + suffix)) return
    }
    const parts = [{ path: oldPath, file_key: key }]
    if (split) {
      const members = this.members.all(path) as Part[]
      members.sort((a, b) => channel(a.path) - channel(b.path))
      if (channel(path) !== 0 || ![1, 5].includes(members.length) ||
        members.some((m, i) => !m.file_key || channel(m.path) !== i + 1)) return
      for (const m of members) parts.push({ path: join(dirname(oldPath), basename(m.path)), file_key: m.file_key })
    }
    return parts
  }

  private matches(parts: Part[], stamp: string): boolean {
    for (const device of this.devices) if (indexedSourceVersion(parts, device) === stamp) return true
    return false
  }

  single(path: string, key: string, oldPath: string, stamp: string): boolean {
    const parts = this.parts(path, key, null, oldPath)
    return !!parts && this.matches(parts, stamp)
  }

  accepts(id: number, saved: Saved, liveStamp?: string): boolean {
    const sound = this.sound(id)
    if (!sound) return false
    const parts = this.parts(sound.path, sound.file_key, sound.version, saved.path)
    if (!parts || !this.matches(parts, saved.stamp)) return false
    if (!liveStamp) return true
    const current = this.parts(sound.path, sound.file_key, sound.version, sound.path)
    return !!current && indexedSourceVersion(current, this.device) === liveStamp
  }
}
