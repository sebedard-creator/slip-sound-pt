import type { TransferRegion } from './proTools'

function milliseconds(seconds: number): number {
  const value = seconds * 1000
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(Math.round(value)))
    throw new Error('Use nonnegative source times within millisecond precision.')
  return value
}

export function validateRegionTimes(value: unknown): TransferRegion {
  if (!value || typeof value !== 'object') throw new Error('Enter valid In and Out times.')
  const { start, end } = value as Partial<TransferRegion>
  if (typeof start !== 'number' || typeof end !== 'number') throw new Error('Enter valid In and Out times.')
  const from = Math.round(milliseconds(start)), to = Math.round(milliseconds(end))
  if (to <= from) throw new Error('Out must be after In at millisecond precision.')
  return { start: from / 1000, end: to / 1000 }
}

export function formatRegionTime(seconds: number): string {
  const value = Math.round(milliseconds(seconds))
  return `${String(Math.floor(value / 60000)).padStart(2, '0')}:${String(Math.floor(value / 1000) % 60).padStart(2, '0')}:${String(value % 1000).padStart(3, '0')}`
}

export function parseRegionTimes(inTime: string, outTime: string): TransferRegion | undefined {
  const values = [inTime.trim(), outTime.trim()]
  if (values.every(value => !value)) return undefined
  if (values.some(value => !value)) throw new Error('Enter both In and Out, or leave both empty for the whole sound.')
  const seconds = values.map(value => {
    // Existing mm:ss values and the former waveform mm:ss.mmm display remain readable.
    const match = /^(\d+):([0-5]\d)(?:(?::|\.)(\d{3}))?$/.exec(value)
    if (!match) throw new Error('Use mm:ss:ms source times, for example 00:10:125 and 00:20:500.')
    const valueMs = Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number(match[3] ?? 0)
    if (!Number.isSafeInteger(valueMs)) throw new Error('The source time is too large.')
    return valueMs / 1000
  })
  return validateRegionTimes({ start: seconds[0], end: seconds[1] })
}

export function formatRegionClipboard(region: TransferRegion): string {
  // Whole milliseconds stay inside the selected interval's source endpoint;
  // rounding an Out at EOF upward could otherwise exceed the real media length.
  const whole = (seconds: number): number => {
    const value = milliseconds(seconds)
    return Math.floor(value + Number.EPSILON * Math.max(1, value) * 2) / 1000
  }
  const validated = validateRegionTimes({ start: whole(region.start), end: whole(region.end) })
  return `${formatRegionTime(validated.start)}\t${formatRegionTime(validated.end)}`
}

export function parseRegionClipboard(text: string): TransferRegion {
  const time = '\\d+:[0-5]\\d(?:(?::|\\.)\\d{3})?'
  const pair = new RegExp(`^(${time})\\s*(?:[\\t\\r\\n]+|–|—|->|→|-|\\s+)\\s*(${time})$`)
  const match = text.length <= 256 ? pair.exec(text.trim()) : null
  if (!match) throw new Error('Clipboard must contain two In/Out times, for example 00:10:125 — 00:20:500.')
  return parseRegionTimes(match[1], match[2])!
}
