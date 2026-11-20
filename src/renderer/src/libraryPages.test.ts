import { describe, expect, it, vi } from 'vitest'
import type { SearchParams, SoundRow } from '../../preload/index'
import { fetchLibraryBoundary, LIBRARY_PAGE_SIZE } from './libraryPages'

const params: SearchParams = { query: 'sfx', channels: 2, sortBy: 'popularity', sortDir: 'desc' }
const sound = (id: number): SoundRow => ({ id, path: `/library/${id}.wav` }) as SoundRow

describe('library boundary navigation', () => {
  it('jumps to the last match among 618967 sounds using one bounded page request', async () => {
    const api = {
      count: vi.fn(async () => 618967),
      search: vi.fn(async (request: SearchParams) =>
        Array.from({ length: Math.min(request.limit!, 618967 - request.offset!) }, (_, index) =>
          sound(request.offset! + index + 1)
        )
      )
    }
    const page = await fetchLibraryBoundary(api, params, 'end', () => false)
    expect(api.count).toHaveBeenCalledWith(params)
    expect(api.search).toHaveBeenCalledExactlyOnceWith({ ...params, offset: 618867, limit: 101 })
    expect(page?.rows).toHaveLength(LIBRARY_PAGE_SIZE)
    expect(page?.rows.at(-1)?.id).toBe(618967)
    expect(page?.hasMore).toBe(false)
  })

  it('returns to the first page with the same filters and sort, retaining the next-page sentinel', async () => {
    const api = {
      count: vi.fn(async () => 618967),
      search: vi.fn(async () => Array.from({ length: 101 }, (_, i) => sound(i + 1)))
    }
    const page = await fetchLibraryBoundary(api, params, 'start', () => false)
    expect(api.search).toHaveBeenCalledExactlyOnceWith({ ...params, offset: 0, limit: 101 })
    expect(page?.rows).toHaveLength(100)
    expect(page?.rows[0].id).toBe(1)
    expect(page?.hasMore).toBe(true)
  })

  it.each([0, 1, 42, 100])(
    'handles %i matches without negative offsets or unnecessary reads',
    async (total) => {
      const api = {
        count: vi.fn(async () => total),
        search: vi.fn(async () => Array.from({ length: total }, (_, i) => sound(i + 1)))
      }
      const page = await fetchLibraryBoundary(api, params, 'end', () => false)
      expect(page).toMatchObject({ offset: 0, total, hasMore: false })
      expect(page?.rows).toHaveLength(total)
      expect(api.search).toHaveBeenCalledTimes(total ? 1 : 0)
    }
  )

  it('does not issue a page query after the search changes while counting', async () => {
    const api = { count: vi.fn(async () => 618967), search: vi.fn() }
    expect(await fetchLibraryBoundary(api, params, 'end', () => true)).toBeUndefined()
    expect(api.search).not.toHaveBeenCalled()
  })

  it('discards a late page after a newer search or navigation', async () => {
    let cancelled = false
    const api = {
      count: vi.fn(async () => 618967),
      search: vi.fn(async () => {
        cancelled = true
        return [sound(618967)]
      })
    }
    expect(await fetchLibraryBoundary(api, params, 'end', () => cancelled)).toBeUndefined()
  })
})
