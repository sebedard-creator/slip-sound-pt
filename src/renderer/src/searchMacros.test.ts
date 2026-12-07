import { expect, it, vi } from 'vitest'
import { MACRO_COLORS, MACRO_SHORTCUTS, SEARCH_MACROS_KEY, getMacroColor, readSearchMacros, validateSearchMacro, writeSearchMacros } from './searchMacros'

const macro = { id: 'saved-1', name: 'Room tones', searchTerm: '(roomtone, "room tone") -traffic' }
function storage(initial: string | null = null): {
  getItem: ReturnType<typeof vi.fn<(key: string) => string | null>>
  setItem: ReturnType<typeof vi.fn<(key: string, value: string) => void>>
  value: () => string | null
} {
  let saved = initial
  return { getItem: vi.fn(() => saved), setItem: vi.fn((_key, value) => { saved = value }), value: () => saved }
}

it('starts empty without writing to local preferences', () => {
  const store = storage()
  expect(readSearchMacros(store)).toEqual([])
  expect(store.setItem).not.toHaveBeenCalled()
})

it('persists names, identifiers and complete boolean expressions across reads', () => {
  const store = storage()
  writeSearchMacros([macro], store)
  expect(store.setItem).toHaveBeenCalledWith(SEARCH_MACROS_KEY, JSON.stringify([macro]))
  expect(readSearchMacros(store)).toEqual([macro])
})

it.each(MACRO_SHORTCUTS)('persists shortcut %s without changing the macro behavior', shortcut => {
  const store = storage()
  const saved = { ...macro, shortcut, clipGainDb: -3, autoSpotMostPopular: true, spotRegion: { start: 1, end: 4 } }
  writeSearchMacros([saved], store)
  expect(readSearchMacros(store)).toEqual([saved])
})

it.each(['10', '', '⌘1', 1, 0, null, {}])('rejects invalid shortcut %s without writing preferences', shortcut => {
  const store = storage(JSON.stringify([macro]))
  expect(() => writeSearchMacros([{ ...macro, shortcut } as never], store)).toThrow('shortcut')
  expect(store.setItem).not.toHaveBeenCalled()
  expect(readSearchMacros(store)).toEqual([macro])
})

it('reserves one macro per shortcut and releases assignments on clearing or deletion', () => {
  const store = storage()
  const first = { ...macro, shortcut: '0' as const }
  const other = { ...macro, id: 'other', name: 'Other' }
  writeSearchMacros([first, other], store)
  store.setItem.mockClear()
  expect(() => writeSearchMacros([first, { ...other, shortcut: '0' }], store)).toThrow('already assigned')
  expect(store.setItem).not.toHaveBeenCalled()
  expect(readSearchMacros(store)).toEqual([first, other])
  writeSearchMacros([{ ...first, shortcut: undefined }, { ...other, shortcut: '0' }], store)
  expect(readSearchMacros(store)).toEqual([macro, { ...other, shortcut: '0' }])
  writeSearchMacros([first], store)
  expect(readSearchMacros(store)).toEqual([first])
})

it('accepts short explicit searches and trims only outer whitespace', () => {
  expect(validateSearchMacro({ ...macro, name: '  RT  ', searchTerm: '  rt  ' }))
    .toEqual({ ...macro, name: 'RT', searchTerm: 'rt' })
  expect(validateSearchMacro({ ...macro, searchTerm: 'x' }).searchTerm).toBe('x')
})

it.each(['', '"open quote', '(unclosed', 'wind NOT', '***', '-rain'])('rejects an invalid expression without overwriting saved macros: %s', term => {
  const store = storage(JSON.stringify([macro]))
  expect(() => writeSearchMacros([{ ...macro, searchTerm: term }], store)).toThrow()
  expect(store.setItem).not.toHaveBeenCalled()
  expect(readSearchMacros(store)).toEqual([macro])
})

it.each(['{', '{}', '[null]', JSON.stringify([macro, macro])])('preserves corrupt or conflicting preferences for recovery: %s', saved => {
  const store = storage(saved)
  expect(() => readSearchMacros(store)).toThrow()
  expect(store.value()).toBe(saved)
  expect(store.setItem).not.toHaveBeenCalled()
})

it.each(['', ' '.repeat(4), 'a'.repeat(81)])('requires a usable name: %s', name => {
  expect(() => validateSearchMacro({ ...macro, name })).toThrow('macro name')
})

it('propagates unavailable storage and failed writes without replacing previous data', () => {
  const store = storage(JSON.stringify([macro]))
  store.setItem.mockImplementation(() => { throw new Error('Storage full') })
  expect(() => writeSearchMacros([], store)).toThrow('Storage full')
  expect(readSearchMacros(store)).toEqual([macro])
  store.getItem.mockImplementation(() => { throw new Error('Storage unavailable') })
  expect(() => readSearchMacros(store)).toThrow('Storage unavailable')
})

it.each(MACRO_COLORS)('persists the $label preset with the original macro identity and query', preset => {
  const store = storage()
  writeSearchMacros([{ ...macro, color: preset.id }], store)
  expect(readSearchMacros(store)).toEqual([{ ...macro, color: preset.id }])
  expect(getMacroColor(readSearchMacros(store)[0].color)).toEqual(preset)
})

it('keeps macros saved before colors were introduced, without rewriting their storage', () => {
  const saved = JSON.stringify([macro])
  const store = storage(saved)
  const loaded = readSearchMacros(store)
  expect(loaded).toEqual([macro])
  expect(getMacroColor(loaded[0].color).id).toBe('gray')
  expect(loaded[0].autoSpotMostPopular === true).toBe(false)
  expect(store.value()).toBe(saved)
  expect(store.setItem).not.toHaveBeenCalled()
})

it.each(['unknown-preset', 'url(https://example.com)', 123, {}])('ignores an unknown cosmetic value without losing saved queries: %s', color => {
  const store = storage(JSON.stringify([{ ...macro, color }]))
  expect(readSearchMacros(store)).toEqual([macro])
  expect(store.setItem).not.toHaveBeenCalled()
})

it.each([false, true])('persists explicit automatic Spot opt-in: %s', autoSpotMostPopular => {
  const store = storage()
  writeSearchMacros([{ ...macro, autoSpotMostPopular }], store)
  expect(readSearchMacros(store)).toEqual([{ ...macro, autoSpotMostPopular }])
})

it.each([-144, -12.5, 0, 6.1, 36])('persists Clip Gain %s with both manual and automatic macros', clipGainDb => {
  for (const autoSpotMostPopular of [false, true]) {
    const store = storage()
    writeSearchMacros([{ ...macro, clipGainDb, autoSpotMostPopular }], store)
    expect(readSearchMacros(store)).toEqual([{ ...macro, clipGainDb, autoSpotMostPopular }])
  }
})

it.each([-145, 37, NaN, Infinity, '6', null, {}])('refuses invalid Clip Gain %s without replacing saved macros', clipGainDb => {
  const store = storage(JSON.stringify([macro]))
  expect(() => writeSearchMacros([{ ...macro, clipGainDb } as never], store)).toThrow('Clip Gain')
  expect(readSearchMacros(store)).toEqual([macro])
  expect(store.setItem).not.toHaveBeenCalled()
})

it.each(['true', 'false', 1, 0, null, {}])('rejects an ambiguous automatic Spot setting instead of enabling a transfer: %s', autoSpotMostPopular => {
  const store = storage(JSON.stringify([macro]))
  expect(() => validateSearchMacro({ ...macro, autoSpotMostPopular })).toThrow('automatically spots')
  expect(readSearchMacros(store)[0].autoSpotMostPopular === true).toBe(false)
  expect(store.setItem).not.toHaveBeenCalled()
})

it.each([['slate', 'blue'], ['petrol', 'turquoise'], ['clay', 'orange'], ['plum', 'purple']])(
  'maps the former %s preset to %s without modifying names, queries or stored data', (previous, current) => {
    const saved = JSON.stringify([{ ...macro, color: previous }])
    const store = storage(saved)
    expect(readSearchMacros(store)).toEqual([{ ...macro, color: current }])
    expect(getMacroColor(previous).id).toBe(current)
    expect(store.value()).toBe(saved)
    expect(store.setItem).not.toHaveBeenCalled()
  })
