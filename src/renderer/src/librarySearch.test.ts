import { expect, it } from 'vitest'
import { canSearchLibrary, librarySearchError } from './librarySearch'

it('starts library search at four trimmed characters, with normalized Unicode and searchable text', () => {
  for (const query of ['', ' ', 'w', 'wi', 'win', ' win ', '----', '🎧🎧🎧🎧', 'e\u0301té']) {
    expect(canSearchLibrary(query), query).toBe(false)
  }
  for (const query of ['wind', ' wind ', '1234', 'étéé', '音楽効果', 'e\u0301tés']) {
    expect(canSearchLibrary(query), query).toBe(true)
  }
})

it('allows explicit Enter searches below the automatic threshold, without accepting empty or punctuation-only queries', () => {
  for (const query of ['a', 'ab', 'cat', '5.1', 'été'])
    expect(canSearchLibrary(query, true)).toBe(true)
  for (const query of ['', ' ', '---']) expect(canSearchLibrary(query, true)).toBe(false)
})

it('waits for complete boolean syntax during typing and exposes an inline explanation', () => {
  for (const query of ['(outdoor, exterior', '"pass by', 'outdoor OR', 'out*door', 'outdoor -', 'outdoor -(light hum']) {
    expect(canSearchLibrary(query)).toBe(false)
    expect(canSearchLibrary(query, true)).toBe(false)
    expect(librarySearchError(query)).toBeTruthy()
  }
  const query = '(outdoor*, exterior, exterieur*, "ext") passby'
  expect(canSearchLibrary(query)).toBe(true)
  expect(librarySearchError(query)).toBeUndefined()
  expect(canSearchLibrary('"a"')).toBe(false)
  expect(canSearchLibrary('"a"', true)).toBe(true)
  expect(canSearchLibrary('roomtone -(light hum) -(light buzz)')).toBe(true)
})
