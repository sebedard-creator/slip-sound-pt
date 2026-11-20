import { describe, expect, it, vi } from 'vitest'
import type { SearchParams, SoundRow } from '../../preload/index'
import { fetchAllMatchingSounds, type SoundSearchApi } from './selection'

function sound(id: number): SoundRow {
  return {
    id,
    path: `/library/sound-${id}.wav`,
    filename: `sound-${id}.wav`,
    popularity: 0,
    duration: id,
    channels: 2,
    sample_rate: 48000,
    filesize: id * 100,
    category: 'Foley',
    subcategory: null,
    confidence: 1,
    matched_terms: [],
    category_manual: false
  }
}

describe('fetchAllMatchingSounds', () => {
  it('loads a large selection in lightweight cursor pages without an unbounded request', async () => {
    const rows = Array.from({ length: 2350 }, (_, i) => sound(i + 1))
    const api: SoundSearchApi = { count: vi.fn().mockResolvedValue(rows.length),
      selectionPage: vi.fn((_params, after) => Promise.resolve(rows.filter(row => row.id > after).slice(0, 1000))) }
    const selected = await fetchAllMatchingSounds(api, { query: 'wind' })
    expect(selected.size).toBe(2350)
    expect(vi.mocked(api.selectionPage).mock.calls.map(call => call[1])).toEqual([0, 1000, 2000])
  })

  it('stops selection fetching when the active search changes', async () => {
    let cancelled = false
    const api: SoundSearchApi = { count: vi.fn().mockResolvedValue(600000),
      selectionPage: vi.fn(async () => { cancelled = true; return [sound(1)] }) }
    await expect(fetchAllMatchingSounds(api, { query: '' }, () => cancelled)).rejects.toThrow('Selection changed')
    expect(api.selectionPage).toHaveBeenCalledTimes(1)
  })

  it('requests every filtered row rather than only the first infinite-scroll page', async () => {
    const params: SearchParams = {
      query: 'footstep',
      category: 'Foley',
      channels: 2,
      availableOnly: true,
      sortBy: 'filename',
      sortDir: 'asc'
    }
    const rows = Array.from({ length: 235 }, (_, index) => sound(index + 1))
    const api: SoundSearchApi = {
      count: vi.fn().mockResolvedValue(rows.length),
      selectionPage: vi.fn().mockResolvedValue(rows)
    }

    const selection = await fetchAllMatchingSounds(api, params)

    expect(api.count).toHaveBeenCalledWith(params)
    expect(api.selectionPage).toHaveBeenCalledWith(params, 0)
    expect(selection.size).toBe(235)
    expect(selection.get('/library/sound-235.wav')).toEqual(rows[234])
  })

  it('does not issue a search when no sounds match the filters', async () => {
    const api: SoundSearchApi = {
      count: vi.fn().mockResolvedValue(0),
      selectionPage: vi.fn()
    }

    const selection = await fetchAllMatchingSounds(api, { query: 'missing' })

    expect(selection.size).toBe(0)
    expect(api.selectionPage).not.toHaveBeenCalled()
  })

  it('keys the selection by path so it remains stable as visible row indexes change', async () => {
    const duplicatePathRows = [sound(1), { ...sound(2), path: sound(1).path }]
    const api: SoundSearchApi = {
      count: vi.fn().mockResolvedValue(duplicatePathRows.length),
      selectionPage: vi.fn().mockResolvedValue(duplicatePathRows)
    }

    const selection = await fetchAllMatchingSounds(api, { query: '' })

    expect(selection.size).toBe(1)
    expect(selection.get('/library/sound-1.wav')?.id).toBe(2)
  })
})
