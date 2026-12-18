import {
  MAX_DUPLICATE_SELECTION,
  type DuplicateGroup,
  type DuplicateMember
} from '../../shared/duplicates'

export function duplicateSelectionCounts(
  selection: ReadonlyMap<number, string>
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const key of selection.values()) counts.set(key, (counts.get(key) ?? 0) + 1)
  return counts
}

// Explicit review action only: keep the first unchecked displayed copy, preserve
// existing choices, and never select unseen members of a partially loaded group.
export function selectDuplicateExtras(
  selection: ReadonlyMap<number, string>,
  groups: readonly { group: DuplicateGroup; members: readonly DuplicateMember[] }[]
): Map<number, string> {
  const next = new Map(selection),
    counts = duplicateSelectionCounts(next)
  for (const { group, members } of groups) {
    const keeper = members.find((member) => !next.has(member.row.id))
    if (!keeper) continue
    for (const member of members) {
      if (member.row.id === keeper.row.id || next.has(member.row.id)) continue
      const count = counts.get(group.key) ?? 0
      if (count >= group.count - 1 || next.size >= MAX_DUPLICATE_SELECTION) break
      next.set(member.row.id, group.key)
      counts.set(group.key, count + 1)
    }
  }
  return next
}
