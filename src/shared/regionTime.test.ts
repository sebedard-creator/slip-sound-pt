import { expect, it } from 'vitest'
import { formatRegionClipboard, formatRegionTime, parseRegionClipboard, parseRegionTimes, validateRegionTimes } from './regionTime'

it.each([
  [0, '00:00:000'], [0.001, '00:00:001'], [12.345, '00:12:345'],
  [65.125, '01:05:125'], [59.9996, '01:00:000'], [3599.9996, '60:00:000']
] as const)('formats %s seconds as %s, carrying rounded milliseconds into minutes', (seconds, expected) => {
  expect(formatRegionTime(seconds)).toBe(expected)
})

it.each([
  ['00:12:345', '01:07:890'], ['00:12.345', '01:07.890'], ['0:12:345', '1:07:890']
])('parses millisecond fields %s–%s without losing precision', (from, to) => {
  expect(parseRegionTimes(from, to)).toEqual({ start: 12.345, end: 67.89 })
})

it('retains second-only inputs and accepts a one-millisecond region', () => {
  expect(parseRegionTimes('00:01', '00:02')).toEqual({ start: 1, end: 2 })
  expect(parseRegionTimes('00:01:001', '00:01:002')).toEqual({ start: 1.001, end: 1.002 })
  expect(validateRegionTimes({ start: 0.5, end: 1.25 })).toEqual({ start: 0.5, end: 1.25 })
})

it('copies whole milliseconds and never rounds a selected Out beyond EOF', () => {
  const text = formatRegionClipboard({ start: 12.3456, end: 59.9996 })
  expect(text).toBe('00:12:345\t00:59:999')
  expect(parseRegionClipboard(text)).toEqual({ start: 12.345, end: 59.999 })
})

it.each(['\t', '\n', ' – ', ' — ', ' -> ', ' → ', ' ', '-'])('pastes a complete pair separated by %j', separator => {
  expect(parseRegionClipboard(`00:12:345${separator}01:07:890`)).toEqual({ start: 12.345, end: 67.89 })
})

it('accepts the former waveform display and copied lines with trailing whitespace', () => {
  expect(parseRegionClipboard(' 0:12.345 – 1:07.890\n')).toEqual({ start: 12.345, end: 67.89 })
})

it.each(['', '00:10:125', 'not a time pair', '00:20:000\t00:10:000',
  '00:10:000\t00:20:000\t00:30:000', '00:01:1000\t00:02:000', '00:60:000\t01:01:000',
  'x'.repeat(257)
])('rejects invalid clipboard data without returning a partial pair: %s', text => {
  expect(() => parseRegionClipboard(text)).toThrow()
})
