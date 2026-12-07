import { canSearchLibrary, librarySearchError } from './librarySearch'
import type { TransferRegion } from '../../shared/proTools'
import { validateRegionTimes } from '../../shared/regionTime'
import { validateClipGainDb } from '../../shared/clipGain'

export const MACRO_COLORS = [
  { id: 'gray', label: 'Gray', background: '#303030', foreground: '#EDEDED', indicator: '#BDBDBD' },
  { id: 'warm-gray', label: 'Warm gray', background: '#73675D', foreground: '#FFFFFF', indicator: '#B9ACA1' },
  { id: 'red', label: 'Red', background: '#9B4343', foreground: '#FFFFFF', indicator: '#D59999' },
  { id: 'pink', label: 'Pink', background: '#9A4770', foreground: '#FFFFFF', indicator: '#D59AB5' },
  { id: 'orange', label: 'Orange', background: '#9A5A2E', foreground: '#FFFFFF', indicator: '#D2AA8C' },
  { id: 'olive', label: 'Dark olive', background: '#AAA85C', foreground: '#101010', indicator: '#CECC9A' },
  { id: 'sage', label: 'Green', background: '#477453', foreground: '#FFFFFF', indicator: '#92B99D' },
  { id: 'turquoise', label: 'Turquoise', background: '#2F7275', foreground: '#FFFFFF', indicator: '#91BCC0' },
  { id: 'blue', label: 'Blue', background: '#3D699C', foreground: '#FFFFFF', indicator: '#8EADD1' },
  { id: 'purple', label: 'Muted purple', background: '#71548C', foreground: '#FFFFFF', indicator: '#B5A0CA' }
] as const
export type MacroColor = (typeof MACRO_COLORS)[number]['id']
export const MACRO_SHORTCUTS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const
export type MacroShortcut = (typeof MACRO_SHORTCUTS)[number]

const LEGACY_COLOR_IDS = { slate: 'blue', petrol: 'turquoise', clay: 'orange', plum: 'purple' } as const

export interface SearchMacro {
  id: string
  name: string
  searchTerm: string
  color?: MacroColor
  autoSpotMostPopular?: boolean
  spotRegion?: TransferRegion
  clipGainDb?: number
  shortcut?: MacroShortcut
}

export const SEARCH_MACROS_KEY = 'slipsound:search-macros'

function findMacroColor(color: unknown): (typeof MACRO_COLORS)[number] | undefined {
  if (typeof color !== 'string') return undefined
  const id = Object.hasOwn(LEGACY_COLOR_IDS, color)
    ? LEGACY_COLOR_IDS[color as keyof typeof LEGACY_COLOR_IDS] : color
  return MACRO_COLORS.find(preset => preset.id === id)
}

export function getMacroColor(color?: unknown): (typeof MACRO_COLORS)[number] {
  return findMacroColor(color) ?? MACRO_COLORS[0]
}

export function validateSearchMacro(value: unknown): SearchMacro {
  if (!value || typeof value !== 'object') throw new Error('Invalid saved search macro.')
  const macro = value as Partial<SearchMacro>
  if (typeof macro.id !== 'string' || !macro.id.trim() || macro.id.length > 80)
    throw new Error('Invalid search macro identifier.')
  if (typeof macro.name !== 'string' || !macro.name.trim() || macro.name.trim().length > 80)
    throw new Error('Enter a macro name of 1–80 characters.')
  if (typeof macro.searchTerm !== 'string' || !canSearchLibrary(macro.searchTerm, true))
    throw new Error(typeof macro.searchTerm === 'string'
      ? librarySearchError(macro.searchTerm) || 'Enter a search term containing a letter or number.'
      : 'Enter a Search Term.')
  if (macro.autoSpotMostPopular !== undefined && typeof macro.autoSpotMostPopular !== 'boolean')
    throw new Error('Choose whether the macro automatically spots its most popular result.')
  if (macro.shortcut !== undefined && !MACRO_SHORTCUTS.includes(macro.shortcut))
    throw new Error('Choose a macro shortcut from 1 to 0, or None.')
  // Color is optional for existing macros. An unknown cosmetic preset must not
  // make saved names or queries inaccessible; render it with the neutral default.
  const color = findMacroColor(macro.color)?.id
  const spotRegion = macro.spotRegion === undefined ? undefined : validateRegionTimes(macro.spotRegion)
  const clipGainDb = macro.clipGainDb === undefined ? undefined : validateClipGainDb(macro.clipGainDb)
  return { id: macro.id, name: macro.name.trim(), searchTerm: macro.searchTerm.trim(),
    ...(color ? { color } : {}),
    ...(clipGainDb === undefined ? {} : { clipGainDb }),
    ...(macro.shortcut === undefined ? {} : { shortcut: macro.shortcut }),
    ...(macro.autoSpotMostPopular === undefined ? {} : { autoSpotMostPopular: macro.autoSpotMostPopular }),
    ...(spotRegion ? { spotRegion } : {}) }
}

function validateList(value: unknown): SearchMacro[] {
  if (!Array.isArray(value)) throw new Error('Saved search macros are not a valid list.')
  const macros = value.map(validateSearchMacro)
  if (new Set(macros.map(macro => macro.id)).size !== macros.length)
    throw new Error('Saved search macros contain duplicate identifiers.')
  const shortcuts = macros.flatMap(macro => macro.shortcut === undefined ? [] : [macro.shortcut])
  if (new Set(shortcuts).size !== shortcuts.length)
    throw new Error('This shortcut is already assigned to another macro. Choose a free shortcut or None.')
  return macros
}

export function readSearchMacros(storage: Pick<Storage, 'getItem'> = localStorage): SearchMacro[] {
  const saved = storage.getItem(SEARCH_MACROS_KEY)
  return saved === null ? [] : validateList(JSON.parse(saved))
}

export function writeSearchMacros(macros: SearchMacro[], storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(SEARCH_MACROS_KEY, JSON.stringify(validateList(macros)))
}
