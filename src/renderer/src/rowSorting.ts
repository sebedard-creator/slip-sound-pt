import type { SoundRow, SortColumn, SortDir } from '../../preload'

// Missing metadata stays last in either direction, matching the result tables.
export function compareSoundRows(a: SoundRow, b: SoundRow, column: SortColumn, direction: SortDir): number {
  const value = (row: SoundRow): string | number | null | undefined => column === 'description' ? row.metadata?.description :
    column === 'library' ? row.metadata?.library : column === 'source' ? row.metadata?.source :
    row[column as keyof SoundRow] as string | number | null
  const left = value(a), right = value(b)
  if (left == null || left === '') return right == null || right === '' ? 0 : 1
  if (right == null || right === '') return -1
  const compared = typeof left === 'number' && typeof right === 'number' ? left - right :
    String(left).localeCompare(String(right), undefined, { sensitivity: 'base' })
  return direction === 'desc' ? -compared : compared
}
