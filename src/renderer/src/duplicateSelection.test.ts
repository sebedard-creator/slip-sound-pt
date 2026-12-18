import { expect, it } from 'vitest'
import { duplicateSelectionCounts, selectDuplicateExtras } from './duplicateSelection'
import { MAX_DUPLICATE_SELECTION } from '../../shared/duplicates'
import type { DuplicateGroup, DuplicateMember } from '../../shared/duplicates'

function review(
  key: string,
  count: number,
  ids: number[]
): { group: DuplicateGroup; members: DuplicateMember[] } {
  return {
    group: { key, count, channels: 2, sampleRate: 48000, frames: 48000 },
    members: ids.map((id) => ({
      row: { id } as DuplicateMember['row'],
      paths: ['/bank/' + id + '.wav']
    }))
  }
}

it('keeps the first unchecked displayed copy and preserves prior manual choices without mutating them', () => {
  const group = review('a', 3, [1, 2, 3])
  expect([...selectDuplicateExtras(new Map(), [group]).keys()]).toEqual([2, 3])
  const previous = new Map([
    [1, 'a'],
    [2, 'a'],
    [99, 'other']
  ])
  const next = selectDuplicateExtras(previous, [group])
  expect(next).toEqual(previous)
  expect(next).not.toBe(previous)
  expect(duplicateSelectionCounts(next)).toEqual(
    new Map([
      ['a', 2],
      ['other', 1]
    ])
  )
  expect(selectDuplicateExtras(next, [review('a', 3, [1, 2])])).toEqual(previous)
})

it('does not select unseen copies and retains one keeper when more members become visible', () => {
  const ids = Array.from({ length: 25 }, (_, i) => i + 1)
  const partial = selectDuplicateExtras(new Map(), [review('split', 25, ids.slice(0, 20))])
  expect(partial.size).toBe(19)
  expect(partial.has(1)).toBe(false)
  expect(partial.has(21)).toBe(false)
  const complete = selectDuplicateExtras(partial, [review('split', 25, ids)])
  expect(complete.size).toBe(24)
  expect(complete.has(1)).toBe(false)
  expect(selectDuplicateExtras(complete, [review('split', 25, ids)])).toEqual(complete)
  expect(selectDuplicateExtras(complete, [review('empty', 2, [])])).toEqual(complete)
})

it('retains cross-page choices across all 16,000 duplicate groups', () => {
  let selected = new Map<number, string>()
  for (let offset = 0; offset < 16000; offset += 100) {
    const groups = Array.from({ length: 100 }, (_, i) => {
      const number = offset + i
      return review(String(number), 2, [number * 2 + 1, number * 2 + 2])
    })
    selected = selectDuplicateExtras(selected, groups)
  }
  expect(selected.size).toBe(16000)
  expect(selected.has(1)).toBe(false)
  expect(selected.has(2)).toBe(true)
  expect([...duplicateSelectionCounts(selected).values()].every((count) => count === 1)).toBe(true)
})

it('enforces the shared selection limit without selecting a group’s retained copy', () => {
  const previous = new Map(
    Array.from({ length: MAX_DUPLICATE_SELECTION - 1 }, (_, i) => [i + 1, 'previous'] as const)
  )
  const ids = [
    MAX_DUPLICATE_SELECTION + 1,
    MAX_DUPLICATE_SELECTION + 2,
    MAX_DUPLICATE_SELECTION + 3
  ]
  const next = selectDuplicateExtras(previous, [review('next', 3, ids)])
  expect(next.size).toBe(MAX_DUPLICATE_SELECTION)
  expect(next.has(ids[0])).toBe(false)
  expect(next.has(ids[1])).toBe(true)
  expect(next.has(ids[2])).toBe(false)
  expect(previous.size).toBe(MAX_DUPLICATE_SELECTION - 1)
})
