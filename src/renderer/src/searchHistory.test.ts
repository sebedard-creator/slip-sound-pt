import { expect, it, vi } from 'vitest'
import { MAX_SEARCH_HISTORY, SEARCH_HISTORY_KEY, readSearchHistory, withRecentSearch, writeSearchHistory, type SearchHistoryEntry } from './searchHistory'

it('keeps the 50 most recent distinct executed queries, newest first', () => {
  let history: SearchHistoryEntry[] = []
  for (let index = 0; index < 55; index++) history = withRecentSearch(history, `sound${index}`)
  expect(history).toHaveLength(MAX_SEARCH_HISTORY)
  expect(history[0]).toBe('sound54')
  expect(history.at(-1)).toBe('sound5')
  const previous = [...history]
  const promoted = withRecentSearch(history, 'sound10')
  expect(promoted[0]).toBe('sound10')
  expect(promoted.filter(query => query === 'sound10')).toHaveLength(1)
  expect(promoted).toHaveLength(50)
  expect(history).toEqual(previous)
})

it('trims outer whitespace, normalizes Unicode and avoids case-only duplicates without rewriting query syntax', () => {
  expect(withRecentSearch(['Forêt', 'wind'], '  FORE\u0302T  ')).toEqual(['FORÊT', 'wind'])
  const query = '(outdoor*, "ext") -(light hum)'
  expect(withRecentSearch([], query)).toEqual([query])
})

it('allows short explicit searches and filters incomplete or unsearchable entries', () => {
  for (const query of ['rt', 'a', '"ext"']) expect(withRecentSearch([], query)).toEqual([query])
  for (const query of ['', '  ', '---', '(wind', '"open', '-wind', 'w'.repeat(4097)])
    expect(withRecentSearch(['valid'], query)).toEqual(['valid'])
})

it('loads saved searches without writing, bounds the list and discards invalid entries', () => {
  const getItem = vi.fn(() => JSON.stringify([null, {}, '', '(wind', 'rt', ' RT ', ...Array.from({ length: 55 }, (_, i) => `sound${i}`)]))
  const history = readSearchHistory({ getItem })
  expect(getItem).toHaveBeenCalledWith(SEARCH_HISTORY_KEY)
  expect(history).toHaveLength(50)
  expect(history.slice(0, 3)).toEqual(['rt', 'sound0', 'sound1'])
})

it.each([null, '{bad', '{}', 'null', '[]'])('recovers empty history from absent or malformed storage: %s', value => {
  expect(readSearchHistory({ getItem: () => value })).toEqual([])
})

it('keeps searches usable when storage is unavailable and exposes a failed save to the caller', () => {
  expect(readSearchHistory({ getItem: () => { throw new Error('Unavailable') } })).toEqual([])
  const setItem = vi.fn(() => { throw new Error('Quota') })
  expect(() => writeSearchHistory(['room'], { setItem })).toThrow('Quota')
})

it('persists only bounded search text and round-trips short and Boolean searches', () => {
  let value: string | null = null
  const storage = { getItem: () => value, setItem: (key: string, text: string): void => {
    expect(key).toBe(SEARCH_HISTORY_KEY)
    value = text
  } }
  const history = ['rt', '(crowd, group*) -traffic']
  writeSearchHistory(history, storage)
  expect(readSearchHistory(storage)).toEqual(history)
})

it('round-trips mixed history, migrates legacy text entries and promotes similarity by library and source path', () => {
  const entry = { kind: 'similarity' as const, folder: '/Bank', path: '/Bank/ref.wav', filename: 'Reference.wav' }
  const old = readSearchHistory({ getItem: () => JSON.stringify(['rt', 'crowd']) })
  const mixed = withRecentSearch(old, entry)
  expect(mixed).toEqual([entry, 'rt', 'crowd'])
  expect(withRecentSearch(mixed, { ...entry, filename: 'Updated label.wav' })).toEqual([
    { ...entry, filename: 'Updated label.wav' }, 'rt', 'crowd'
  ])
  const other = { ...entry, folder: '/Other Bank' }
  expect(withRecentSearch(mixed, other)).toEqual([other, entry, 'rt', 'crowd'])
  let value = ''
  writeSearchHistory(mixed, { setItem: (_key, json) => { value = json } })
  expect(readSearchHistory({ getItem: () => value })).toEqual(mixed)
})

it('shares the 50-entry bound across text and Similarity and discards corrupt source references', () => {
  const mixed = Array.from({ length: 60 }, (_, i) => i % 2 ? `query${i}` :
    { kind: 'similarity', folder: '/Bank', path: `/Bank/${i}.wav`, filename: `${i}.wav` })
  expect(readSearchHistory({ getItem: () => JSON.stringify(mixed) })).toEqual(mixed.slice(0, 50))
  for (const entry of [null, {}, { kind: 'similarity' }, { kind: 'similarity', folder: '/B', path: 1, filename: 'x' },
    { kind: 'similarity', folder: '/B', path: '', filename: 'x' },
    { kind: 'similarity', folder: '/B', path: '/B/a\0.wav', filename: 'x' }])
    expect(readSearchHistory({ getItem: () => JSON.stringify([entry, 'rt']) })).toEqual(['rt'])
})

it('keeps precise region searches distinct from whole-file references and replays their original bounds', () => {
  const entry = { kind: 'similarity' as const, folder: '/Bank', path: '/Bank/sequence.wav', filename: 'Sequence.wav' }
  const region = { start: 1.000125, end: 2.375125 }
  const history = withRecentSearch([entry, 'door'], { ...entry, region })
  expect(history).toEqual([{ ...entry, region }, entry, 'door'])
  expect(withRecentSearch(history, { ...entry, region })).toEqual(history)
  const other = { ...entry, region: { start: 3, end: 4 } }
  expect(withRecentSearch(history, other)).toEqual([other, ...history])
  expect(readSearchHistory({ getItem: () => JSON.stringify(history) })).toEqual(history)
  for (const invalid of [{ start: 2, end: 1 }, { start: -1, end: 1 }, { start: '1', end: 2 }, null])
    expect(readSearchHistory({ getItem: () => JSON.stringify([{ ...entry, region: invalid }, entry]) })).toEqual([entry])
})

it('round-trips CLAP text queries separately from metadata searches without applying Boolean syntax', () => {
  const query = 'door "closing (slowly) - wind'
  const entry = { kind: 'clap-text' as const, folder: '/Bank', query }
  const saved = withRecentSearch(['heavy door closing'], entry)
  expect(saved).toEqual([entry, 'heavy door closing'])
  expect(readSearchHistory({ getItem: () => JSON.stringify(saved) })).toEqual(saved)
  expect(withRecentSearch(saved, { ...entry, query: query.toUpperCase() })).toEqual([{ ...entry, query: query.toUpperCase() }, 'heavy door closing'])
  expect(readSearchHistory({ getItem: () => JSON.stringify([{ ...entry, query: '' }, { ...entry, folder: '' }, { ...entry, query: 'x'.repeat(513) }, 'rt']) })).toEqual(['rt'])
})
