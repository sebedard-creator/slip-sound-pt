import { expect, it } from 'vitest'
import type { SoundRow } from '../../preload'
import { compareSoundRows } from './rowSorting'
const row = (filename: string, duration: number | null, description?: string): SoundRow => ({
  id: filename.charCodeAt(0), path: filename, filename, duration, channels: 2, sample_rate: 48000, filesize: 1,
  popularity: 0, category: '', subcategory: null, confidence: 0, category_manual: false, matched_terms: [], metadata: { description }
})
it('uses indexed metadata rather than the filename for description sorting', () => {
  const a = row('A.wav', 10, 'Beta'), b = row('Z.wav', 2, 'alpha')
  expect([a, b].sort((a, b) => compareSoundRows(a, b, 'description', 'asc'))).toEqual([b, a])
})
it('sorts numeric columns numerically and keeps missing values last in both directions', () => {
  const a = row('A.wav', 10), b = row('B.wav', 2), missing = row('C.wav', null)
  expect([missing, a, b].sort((a, b) => compareSoundRows(a, b, 'duration', 'asc'))).toEqual([b, a, missing])
  expect([missing, a, b].sort((a, b) => compareSoundRows(a, b, 'duration', 'desc'))).toEqual([a, b, missing])
})
it('leaves equal column values tied so the original similarity ranking remains stable', () => {
  expect(compareSoundRows(row('Z.wav', 2), row('A.wav', 2), 'duration', 'asc')).toBe(0)
})
