import { expect, it } from 'vitest'
import { clapTextQuery, MAX_CLAP_TEXT_LENGTH } from './clapText'

it('keeps natural descriptions independent of Boolean metadata-search syntax', () => {
  expect(clapTextQuery('  heavy front door closing  ')).toBe('heavy front door closing')
  expect(clapTextQuery('door "closing (slowly) - wind')).toBe('door "closing (slowly) - wind')
  expect(clapTextQuery('fore\u0302t')).toBe('forêt')
  expect(clapTextQuery('a')).toBe('a')
  expect(clapTextQuery('x'.repeat(MAX_CLAP_TEXT_LENGTH))).toHaveLength(MAX_CLAP_TEXT_LENGTH)
})

it.each([undefined, null, 123, {}, '', '   ', '---', 'wind\0rain', 'wind\nrain', 'wind\u007frain', 'x'.repeat(MAX_CLAP_TEXT_LENGTH + 1)])(
  'rejects unusable or oversized descriptions: %j', value => {
    expect(() => clapTextQuery(value)).toThrow(/description/)
  })
