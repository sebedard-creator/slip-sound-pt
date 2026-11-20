import type { SearchParams, SoundRow } from '../../preload/index'

export const LIBRARY_PAGE_SIZE = 100

// Jump by database offset, without fetching all the intervening sound rows.
export async function fetchLibraryBoundary(
  api: {
    count: (params: SearchParams) => Promise<number>
    search: (params: SearchParams) => Promise<SoundRow[]>
  },
  params: SearchParams,
  edge: 'start' | 'end',
  cancelled: () => boolean
): Promise<{ offset: number; total: number; rows: SoundRow[]; hasMore: boolean } | undefined> {
  const total = await api.count(params)
  if (cancelled()) return undefined
  const offset = edge === 'end' ? Math.max(0, total - LIBRARY_PAGE_SIZE) : 0
  const page = total ? await api.search({ ...params, offset, limit: LIBRARY_PAGE_SIZE + 1 }) : []
  if (cancelled()) return undefined
  return {
    offset,
    total,
    rows: page.slice(0, LIBRARY_PAGE_SIZE),
    hasMore: page.length > LIBRARY_PAGE_SIZE
  }
}
