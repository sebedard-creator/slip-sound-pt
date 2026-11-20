import { ftsQuery } from '../../shared/searchQuery'

export const MIN_SEARCH_CHARACTERS = 4
export function librarySearchError(query: string): string | undefined {
  try {
    ftsQuery(query)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid search expression.'
  }
}

export function canSearchLibrary(query: string, manual = false): boolean {
  const text = query.trim().normalize('NFC')
  return (
    Array.from(text).length >= (manual ? 1 : MIN_SEARCH_CHARACTERS) &&
    /[\p{L}\p{N}]/u.test(text) &&
    !librarySearchError(text)
  )
}
