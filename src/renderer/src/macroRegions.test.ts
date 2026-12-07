import { expect, it, vi } from 'vitest'
import { formatRegionTime, parseRegionTimes } from '../../shared/regionTime'
import { readSearchMacros, writeSearchMacros, type SearchMacro } from './searchMacros'

it('keeps the whole-sound behavior when both source times are empty', () => {
  expect(parseRegionTimes('', ' ')).toBeUndefined()
})

it.each([
  { from: '00:00', to: '00:05', start: 0, end: 5 },
  { from: '1:05', to: '02:00', start: 65, end: 120 },
  { from: ' 60:00 ', to: ' 61:01 ', start: 3600, end: 3661 }
])('parses source offsets $from–$to, including sounds longer than one hour', ({ from, to, start, end }) => {
  expect(parseRegionTimes(from, to)).toEqual({ start, end })
})

it.each([
  ['00:10', ''], ['', '00:20'], ['00:20', '00:10'], ['00:10', '00:10'],
  ['-1:00', '00:10'], ['00:60', '02:00'], ['00:01.5', '00:10'], ['00:00', '1:2'],
  ['hello', '00:10'], ['00:00', '00:00'], ['99999999999999999999:00', '99999999999999999999:01']
])('rejects incomplete or invalid offsets %s–%s instead of falling back to the whole sound', (from, to) => {
  expect(() => parseRegionTimes(from, to)).toThrow()
})

it('round-trips a saved region with its macro, preserving its name, query and opt-in', () => {
  const macro = { id: 'region-test', name: 'Door opening', searchTerm: 'door opening',
    color: 'blue' as const, autoSpotMostPopular: true, spotRegion: { start: 65, end: 125 } }
  let saved = ''
  writeSearchMacros([macro], { setItem: (_key, value) => { saved = value } })
  expect(readSearchMacros({ getItem: () => saved })).toEqual([macro])
  expect(formatRegionTime(macro.spotRegion.start)).toBe('01:05:000')
  expect(formatRegionTime(macro.spotRegion.end)).toBe('02:05:000')
})

it('preserves millisecond offsets when a macro is saved and loaded again', () => {
  const macro = { id: 'milliseconds', name: 'Precise slice', searchTerm: 'impact', autoSpotMostPopular: true,
    spotRegion: { start: 12.345, end: 67.89 } }
  let saved = ''
  writeSearchMacros([macro], { setItem: (_key, value) => { saved = value } })
  expect(readSearchMacros({ getItem: () => saved })).toEqual([macro])
})

it.each([null, {}, { start: -1, end: 20 }, { start: 10, end: 9 }, { start: 10, end: 10 },
  { start: '0', end: 10 }, { start: 1.0001, end: 1.0002 }, { start: 0, end: Infinity },
  { start: NaN, end: 10 }, { start: Number.MAX_SAFE_INTEGER + 1, end: Number.MAX_SAFE_INTEGER + 2 }
])('blocks unsafe saved source bounds: %j', spotRegion => {
  const setItem = vi.fn()
  const candidate = { id: 'region-test', name: 'Door', searchTerm: 'door', autoSpotMostPopular: true, spotRegion }
  expect(() => writeSearchMacros([candidate as unknown as SearchMacro], { setItem })).toThrow()
  expect(setItem).not.toHaveBeenCalled()
})
