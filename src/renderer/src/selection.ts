import type { SearchParams, SoundRow } from '../../preload/index'

export interface SoundSearchApi {
  count: (params: SearchParams) => Promise<number>
  selectionPage: (params: SearchParams, afterId: number) => Promise<SoundRow[]>
}

export async function fetchAllMatchingSounds(
  api: SoundSearchApi, params: SearchParams, cancelled: () => boolean = () => false,
  progress: (done: number, total: number) => void = () => {}
): Promise<Map<string, SoundRow>> {
  const total = await api.count(params)
  if (cancelled()) throw new Error('Selection changed')
  progress(0, total)
  const selected = new Map<string, SoundRow>()
  let after = 0
  let fetched = 0
  while (fetched < total && !cancelled()) {
    const rows = await api.selectionPage(params, after)
    if (cancelled()) throw new Error('Selection changed')
    if (!rows.length) break
    const next = rows[rows.length - 1].id
    if (next <= after) throw new Error('Selection cursor did not advance')
    for (const row of rows) selected.set(row.path, row)
    after = next
    fetched += rows.length
    progress(fetched, total)
  }
  if (cancelled()) throw new Error('Selection changed')
  return selected
}
