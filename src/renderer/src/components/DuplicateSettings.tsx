import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { ChevronRight, RefreshCw } from 'lucide-solid'
import {
  MAX_DUPLICATE_PAGE_SIZE,
  MAX_DUPLICATE_SELECTION,
  DUPLICATE_TRASH_BATCH_SIZE,
  type DuplicateGroup,
  type DuplicateMember,
  type DuplicateMembers,
  type DuplicateGroups,
  type DuplicateSettings as Settings,
  type DuplicateStatus
} from '../../../shared/duplicates'
import { mediaDescription } from '../../../shared/catalog'
import { duplicateSelectionCounts, selectDuplicateExtras } from '../duplicateSelection'
import { formatRegionTime } from '../../../shared/regionTime'
import { Button } from './ui/Button'

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'short',
  timeStyle: 'medium'
})
function dateLabel(value?: number): string {
  return value !== undefined && Number.isFinite(new Date(value).getTime())
    ? dateFormatter.format(value)
    : '—'
}

export default function DuplicateSettings(): JSX.Element {
  const [settings, setSettings] = createSignal<Settings>(),
    [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal(''),
    [message, setMessage] = createSignal('')
  const [movedPaths, setMovedPaths] = createSignal<string[]>([])
  const [page, setPage] = createSignal<DuplicateGroups>({ groups: [], total: 0, offset: 0 })
  const [pageSize, setPageSize] = createSignal(50)
  const [loadingPage, setLoadingPage] = createSignal(false)
  const [memberPages, setMemberPages] = createSignal(new Map<string, DuplicateMembers>())
  const [loadingMembers, setLoadingMembers] = createSignal(new Set<string>())
  const [expanded, setExpanded] = createSignal(new Set<number>())
  const [selected, setSelected] = createSignal(new Map<number, string>())
  const [keepers, setKeepers] = createSignal(new Map<number, number>())
  const [preparingDefaults, setPreparingDefaults] = createSignal(false)
  const [trashRequest, setTrashRequest] = createSignal<{ count: number; finishing: boolean }>()
  const [elapsed, setElapsed] = createSignal(0)
  const [cancelling, setCancelling] = createSignal(false)
  let operationTimer: ReturnType<typeof setInterval> | undefined
  let defaultSession: string | undefined
  const counts = createMemo(() => duplicateSelectionCounts(selected()))
  const displayedCopies = createMemo(() =>
    [...memberPages().values()].reduce((total, value) => total + value.members.length, 0)
  )
  let alive = true,
    latest: DuplicateStatus | undefined,
    loadSequence = 0
  let tableWrap: HTMLDivElement | undefined
  let requestedOffset = 0
  const status = (): DuplicateStatus | undefined => settings()?.status ?? undefined
  const trashStep = createMemo(() => {
    if (
      !trashRequest() ||
      trashRequest()?.finishing ||
      status()?.phase !== 'trash' ||
      status()?.trashProgress?.stage === 'confirm'
    )
      return undefined
    return status()?.trashProgress
  })
  const running = (): boolean =>
    pending() || (!!status() && !['idle', 'review'].includes(status()!.phase))
  const browsingBusy = (): boolean => running() || loadingPage() || loadingMembers().size > 0
  const reviewBusy = (): boolean => browsingBusy() || preparingDefaults()
  const count = (key: string): number => counts().get(key) ?? 0
  const totalPages = (): number => Math.max(1, Math.ceil(page().total / pageSize()))

  async function load(offset = 0, limit = pageSize()): Promise<void> {
    const seq = ++loadSequence
    requestedOffset = offset
    setLoadingPage(true)
    setPageSize(limit)
    try {
      const result = await window.api.duplicateGroups(offset, limit)
      if (!alive || seq !== loadSequence) return
      if (result.total > 0 && offset >= result.total) {
        await load(Math.floor((result.total - 1) / limit) * limit, limit)
        return
      }
      if (!result.total) {
        result.offset = 0
        requestedOffset = 0
      }
      setPage(result)
      setMemberPages(new Map())
      setExpanded(new Set<number>())
      if (tableWrap) tableWrap.scrollTop = 0
      let next = 0
      // Bound IPC/metadata reads when a page contains many independent groups.
      await Promise.all(
        Array.from({ length: Math.min(4, result.groups.length) }, async () => {
          while (alive && seq === loadSequence && next < result.groups.length) {
            const group = result.groups[next++]
            try {
              const members = await window.api.duplicateMembers(group.key, 0, 2)
              if (alive && seq === loadSequence)
                setMemberPages((current) => new Map(current).set(group.key, members))
            } catch (cause) {
              if (alive && seq === loadSequence)
                setError('Some copies could not be loaded. Refresh results. ' + String(cause))
            }
          }
        })
      )
    } catch (cause) {
      if (alive && seq === loadSequence) setError(String(cause))
    } finally {
      if (alive && seq === loadSequence) setLoadingPage(false)
    }
  }
  async function refresh(resetDefaults = false): Promise<void> {
    const result = await window.api.getDuplicateSettings()
    if (!alive) return
    const previous = settings()
    if (
      previous &&
      (previous.library !== result.library || previous.status?.session !== result.status?.session)
    ) {
      setSelected(new Map())
      setKeepers(new Map())
      defaultSession = undefined
    }
    setSettings({
      ...result,
      status: latest?.session === result.status?.session ? latest! : result.status
    })
    if (result.library) await load(requestedOffset)
    if (!alive) return
    if (
      result.library &&
      result.online &&
      (result.status?.phase === 'idle' || result.status?.phase === 'review') &&
      (resetDefaults || defaultSession !== result.status.session)
    ) {
      if (preparingDefaults()) return
      setPreparingDefaults(true)
      try {
        const defaults = await window.api.defaultDuplicateSelection(resetDefaults)
        if (!alive || settings()?.status?.session !== defaults.session) return
        defaultSession = defaults.session
        if (!defaults.cancelled) {
          setSelected(new Map(defaults.selected.map((entry) => [entry.id, entry.group])))
          setKeepers(new Map(defaults.keepers.map((entry) => [entry.id, entry.modifiedAt])))
          setMessage(
            [
              defaults.skippedGroups
                ? defaults.skippedGroups +
                  ' group(s) left unchecked because their file dates could not be read.'
                : '',
              defaults.limited
                ? 'Selection capped at ' +
                  MAX_DUPLICATE_SELECTION.toLocaleString() +
                  ' sounds. Reset defaults after this batch to select remaining extras.'
                : ''
            ]
              .filter(Boolean)
              .join(' ')
          )
        } else setMessage('Default selection stopped. Your choices were retained.')
      } catch (cause) {
        if (alive) setError(String(cause))
      } finally {
        if (alive) setPreparingDefaults(false)
      }
      if (alive) await load(requestedOffset)
    }
  }
  onMount(() => {
    onCleanup(
      window.api.onDuplicateProgress((value) => {
        const previous = status()
        latest = value
        if (settings()?.library !== value.library) return
        if (previous?.session !== value.session) {
          setSelected(new Map())
          setKeepers(new Map())
          defaultSession = undefined
        }
        setSettings((current) => (current ? { ...current, status: value } : current))
        if (
          value.phase === 'idle' &&
          (previous?.phase === 'scan' || previous?.phase === 'stopping') &&
          !preparingDefaults()
        )
          void refresh().catch((cause) => {
            if (alive) setError(String(cause))
          })
      })
    )
    void refresh().catch((cause) => {
      if (alive) setError(String(cause))
    })
  })
  onCleanup(() => {
    alive = false
    loadSequence++
    clearInterval(operationTimer)
  })

  async function scan(): Promise<void> {
    setPending(true)
    setError('')
    setMessage('')
    setSelected(new Map())
    defaultSession = undefined
    try {
      await window.api.scanDuplicates()
      if (alive) await refresh()
    } catch (cause) {
      if (alive) setError(String(cause))
    } finally {
      if (alive) setPending(false)
    }
  }
  async function trash(limit = MAX_DUPLICATE_SELECTION): Promise<void> {
    const current = status()
    if (!current || !selected().size || reviewBusy()) return
    setPending(true)
    setError('')
    setMessage('')
    setMovedPaths([])
    const ids = [...selected().keys()].slice(0, limit)
    const started = performance.now()
    setTrashRequest({ count: ids.length, finishing: false })
    setElapsed(0)
    setCancelling(false)
    operationTimer = setInterval(
      () => setElapsed(Math.floor((performance.now() - started) / 1000)),
      1000
    )
    try {
      // Let the busy state paint before marshaling a large global selection to the main process.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const result = await window.api.trashDuplicates({
        session: current.session,
        ids
      })
      if (!alive) return
      if (!result.cancelled) {
        const moved = new Set(result.movedIds ?? ids)
        setSelected((previous) => new Map([...previous].filter(([id]) => !moved.has(id))))
        setMessage(result.moved + ' physical file(s) sent to macOS Trash.')
        setMovedPaths(result.movedPaths)
        setError(result.failed.join('\n'))
        setTrashRequest({ count: ids.length, finishing: true })
        await refresh()
      } else setMessage('Canceled. No files were moved.')
    } catch (cause) {
      if (alive) setError(String(cause))
    } finally {
      clearInterval(operationTimer)
      if (alive) {
        setTrashRequest(undefined)
        setPending(false)
      }
    }
  }
  function toggle(id: number, group: DuplicateGroup, checked: boolean): void {
    if (
      reviewBusy() ||
      (checked &&
        (count(group.key) >= group.count - 1 || selected().size >= MAX_DUPLICATE_SELECTION))
    )
      return
    setSelected((current) => {
      const next = new Map(current)
      if (checked) next.set(id, group.key)
      else next.delete(id)
      return next
    })
  }
  function selectExtras(groups: DuplicateGroup[]): void {
    if (reviewBusy()) return
    setSelected((current) =>
      selectDuplicateExtras(
        current,
        groups.map((group) => ({
          group,
          members: memberPages().get(group.key)?.members ?? []
        }))
      )
    )
  }
  function clearPage(): void {
    if (reviewBusy()) return
    const keys = new Set(page().groups.map((group) => group.key))
    setSelected((current) => new Map([...current].filter(([, key]) => !keys.has(key))))
  }
  function goToPage(value: number): void {
    if (browsingBusy() || !Number.isFinite(value)) return
    void load((Math.max(1, Math.min(totalPages(), Math.trunc(value))) - 1) * pageSize())
  }
  async function more(group: DuplicateGroup): Promise<void> {
    if (reviewBusy()) return
    const seq = loadSequence,
      previous = memberPages().get(group.key)
    if (!previous || previous.members.length >= previous.total) return
    setLoadingMembers((current) => new Set(current).add(group.key))
    try {
      const result = await window.api.duplicateMembers(
        group.key,
        previous.members.length,
        MAX_DUPLICATE_PAGE_SIZE
      )
      if (alive && seq === loadSequence)
        setMemberPages((current) =>
          new Map(current).set(group.key, {
            ...result,
            offset: 0,
            members: [...previous.members, ...result.members]
          })
        )
    } catch (cause) {
      if (alive && seq === loadSequence) setError(String(cause))
    } finally {
      if (alive)
        setLoadingMembers((current) => {
          const next = new Set(current)
          next.delete(group.key)
          return next
        })
    }
  }
  function toggleDetails(id: number): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  function fields(member: DuplicateMember): [string, string][] {
    return [
      ['Description', mediaDescription(member.row.metadata) || ''],
      ['Category', member.row.category || ''],
      ['Library', member.row.metadata?.library || ''],
      ['Source', member.row.metadata?.source || '']
    ]
  }
  function Group(props: { group: DuplicateGroup; number: number }): JSX.Element {
    const data = (): DuplicateMembers | undefined => memberPages().get(props.group.key)
    return (
      <tbody
        aria-label={'Identical audio group ' + props.number}
        class="border-t-2 border-[var(--border-color)]"
      >
        <tr class="bg-[var(--bg-panel-header)]">
          <td colSpan={9} class="px-2 py-1">
            <div class="flex items-center gap-3">
              <strong>Group {props.number}</strong>
              <span class="text-[var(--text-muted)]">
                {props.group.count} copies · {props.group.channels} ch · {props.group.sampleRate} Hz
                · {formatRegionTime(props.group.frames / props.group.sampleRate)}
              </span>
              <Show when={count(props.group.key) > 0}>
                <span class="text-red-300">{count(props.group.key)} selected</span>
              </Show>
              <button
                type="button"
                class="ml-auto shrink-0 underline disabled:opacity-40"
                disabled={reviewBusy() || !data() || selected().size >= MAX_DUPLICATE_SELECTION}
                title="Select displayed extra copies, keeping the first unchecked displayed copy. Existing choices are retained."
                onClick={() => selectExtras([props.group])}
              >
                Select extras
              </button>
            </div>
          </td>
        </tr>
        <For each={data()?.members}>
          {(member) => (
            <>
              <tr
                class="border-t border-[var(--border-color)]/40 hover:bg-white/5"
                classList={{ 'bg-red-500/10': selected().has(member.row.id) }}
              >
                <td class="px-2 py-0.5 text-center">
                  <input
                    type="checkbox"
                    aria-label={'Send ' + member.row.filename + ' to Trash'}
                    checked={selected().has(member.row.id)}
                    disabled={
                      reviewBusy() ||
                      (!selected().has(member.row.id) &&
                        (count(props.group.key) >= props.group.count - 1 ||
                          selected().size >= MAX_DUPLICATE_SELECTION))
                    }
                    onChange={(event) =>
                      toggle(member.row.id, props.group, event.currentTarget.checked)
                    }
                  />
                </td>
                <td class="px-1 py-0.5" title={member.row.filename}>
                  <div class="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      class="shrink-0 p-0.5"
                      aria-label={'Details for ' + member.row.filename}
                      aria-expanded={expanded().has(member.row.id)}
                      onClick={() => toggleDetails(member.row.id)}
                    >
                      <ChevronRight
                        size={13}
                        class={expanded().has(member.row.id) ? 'rotate-90' : ''}
                      />
                    </button>
                    <span class="truncate select-text font-medium">{member.row.filename}</span>
                    <Show when={keepers().has(member.row.id) && !selected().has(member.row.id)}>
                      <span
                        class="shrink-0 text-xs text-green-300"
                        title="Kept by default: newest file modification date in this group."
                      >
                        Keep newest
                      </span>
                    </Show>
                    <Show when={member.paths.length > 1}>
                      <span
                        class="shrink-0 text-xs text-[var(--text-muted)]"
                        title="All split-channel files move together"
                      >
                        {member.paths.length}×
                      </span>
                    </Show>
                  </div>
                </td>
                <For each={fields(member)}>
                  {([, value]) => (
                    <td
                      class="truncate select-text border-l border-[var(--border-color)]/30 px-1 py-0.5"
                      title={value}
                    >
                      {value || '—'}
                    </td>
                  )}
                </For>
                <td class="px-1 py-0.5 text-right tabular-nums">{member.row.popularity}</td>
                <td
                  class="truncate px-1 py-0.5 text-xs tabular-nums text-[var(--text-muted)]"
                  title={'File modification date: ' + dateLabel(member.modifiedAt)}
                >
                  {dateLabel(member.modifiedAt)}
                </td>
                <td
                  class="truncate select-text border-l border-[var(--border-color)]/30 px-1 py-0.5 text-[var(--text-muted)]"
                  title={member.paths.join('\n')}
                >
                  {member.row.path}
                </td>
              </tr>
              <Show when={expanded().has(member.row.id)}>
                <tr>
                  <td
                    colSpan={9}
                    class="border-t border-[var(--border-color)]/40 bg-black/20 px-4 py-2"
                  >
                    <dl class="grid grid-cols-2 gap-x-6 gap-y-1 whitespace-pre-wrap break-words select-text">
                      <For each={fields(member)}>
                        {([label, value]) => (
                          <div>
                            <dt class="text-xs text-[var(--text-muted)]">{label}</dt>
                            <dd>{value || '—'}</dd>
                          </div>
                        )}
                      </For>
                    </dl>
                    <p class="mt-1 select-text break-all">{member.row.filename}</p>
                    <p class="text-[var(--text-muted)]">
                      Modified: {dateLabel(member.modifiedAt)}. For split sets, the latest modified
                      channel determines the set’s date.
                    </p>
                    <For each={member.paths}>
                      {(path) => (
                        <p class="select-text break-all text-[var(--text-muted)]">{path}</p>
                      )}
                    </For>
                    <Show when={member.paths.length > 1}>
                      <p>Split set: every channel moves together.</p>
                    </Show>
                  </td>
                </tr>
              </Show>
            </>
          )}
        </For>
        <Show when={!data()}>
          <tr>
            <td colSpan={9} class="px-2 py-1 text-[var(--text-muted)]">
              {loadingPage() ? 'Loading copies…' : 'Copies unavailable. Refresh results.'}
            </td>
          </tr>
        </Show>
        <Show when={data() && data()!.members.length < data()!.total}>
          <tr>
            <td colSpan={9} class="px-2 py-1 text-[var(--text-muted)]">
              {data()!.members.length} / {data()!.total} copies displayed ·{' '}
              <button
                type="button"
                disabled={reviewBusy()}
                class="underline disabled:opacity-40"
                onClick={() => void more(props.group)}
              >
                Load up to 100 more copies
              </button>
            </td>
          </tr>
        </Show>
      </tbody>
    )
  }

  return (
    <section
      id="settings-section-duplicates"
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      aria-labelledby="settings-duplicates-title"
    >
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        <h3 id="settings-duplicates-title" class="mr-auto font-semibold">
          Duplicate Finder
        </h3>
        <Button
          id="duplicates-scan"
          size="xs"
          variant="primary"
          disabled={reviewBusy() || !settings()?.online}
          onClick={() => void scan()}
        >
          {status()?.scan && !status()?.scan?.complete ? 'Resume scan' : 'Scan library'}
        </Button>
        <Show
          when={
            status()?.phase === 'scan' ||
            status()?.phase === 'review' ||
            status()?.phase === 'stopping'
          }
        >
          <Button
            id="duplicates-stop"
            size="xs"
            disabled={status()?.phase === 'stopping'}
            onClick={() =>
              void window.api.stopDuplicateScan().catch((cause) => setError(String(cause)))
            }
          >
            {status()?.phase === 'review' ? 'Stop preparation' : 'Stop'}
          </Button>
        </Show>
        <Button
          size="xs"
          disabled={reviewBusy()}
          onClick={() => {
            setError('')
            void refresh().catch((cause) => {
              if (alive) setError(String(cause))
            })
          }}
        >
          Refresh results
        </Button>
      </div>
      <Show when={trashRequest()}>
        {(operation) => (
          <div
            id="duplicates-operation-status"
            class="shrink-0 rounded-[3px] border border-[var(--border-color)] bg-[var(--bg-panel-header)] px-2 py-1.5"
          >
            <div class="flex min-w-0 items-center gap-2 text-sm">
              <RefreshCw size={14} class="shrink-0 animate-spin" aria-hidden="true" />
              <span role="status" class="min-w-0 flex-1 truncate" title={status()?.currentFile}>
                {cancelling()
                  ? 'Stopping after the current complete sound…'
                  : operation().finishing
                    ? 'Refreshing duplicate results…'
                    : status()?.phase === 'trash'
                      ? status()?.message
                      : 'Preparing ' + operation().count.toLocaleString() + ' selected sounds…'}
              </span>
              <span id="duplicates-operation-elapsed" class="shrink-0 tabular-nums">
                {elapsed()} s
              </span>
              <Button
                size="xs"
                disabled={cancelling() || operation().finishing || status()?.phase !== 'trash'}
                onClick={() => {
                  setCancelling(true)
                  void window.api.cancelDuplicateTrash().catch((cause) => setError(String(cause)))
                }}
              >
                Cancel
              </Button>
            </div>
            <Show
              when={trashStep()}
              fallback={
                <progress
                  aria-label="Preparing duplicate Trash operation"
                  class="mt-1 h-1 w-full"
                />
              }
            >
              {(progress) => (
                <div class="flex items-center gap-2">
                  <progress
                    aria-label="Duplicate Trash progress"
                    class="h-1 flex-1"
                    max={Math.max(1, progress().total)}
                    value={progress().done}
                  />
                  <span class="text-xs tabular-nums">
                    {progress().done.toLocaleString()} / {progress().total.toLocaleString()}
                  </span>
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>
      <Show when={settings()} fallback={<p role="status">Loading…</p>}>
        <Show when={settings()!.library} fallback={<p>Open a Local library first.</p>}>
          <details class="shrink-0 text-xs text-[var(--text-muted)]">
            <summary>Exact audio matching · Scan, resume and safety</summary>
            <p class="mt-1 select-text break-all">Active library: {settings()!.library}</p>
            <p class="mt-1">
              Every decoded sample is compared in channel order at the original sample rate.
              Metadata and encoding are ignored. Scans can stop/resume across restarts. Extra copies
              across all groups are selected by default, keeping the newest file modification date
              unchecked. Equal dates use filename/ID order; split sets use their latest modified
              channel. Groups with unreadable dates stay unchecked. Manual choices remain across
              pages; Reset to newest reapplies defaults. At least one complete copy must remain;
              split sets move together. Before Trash, audio is verified again and native
              confirmation is required. No permanent-delete fallback.
            </p>
          </details>
          <Show when={status()?.scan}>
            <Show
              when={
                status()?.phase === 'scan' ||
                (status()?.phase === 'stopping' && !preparingDefaults())
              }
            >
              <progress
                class="h-2 w-full shrink-0"
                max={Math.max(1, status()!.scan!.total)}
                value={status()!.scan!.done}
              />
            </Show>
            <p class="shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
              {status()!.scan!.done.toLocaleString()} / {status()!.scan!.total.toLocaleString()}{' '}
              checked · {status()!.scan!.reused.toLocaleString()} reused ·{' '}
              {status()!.scan!.failed.toLocaleString()} failed
            </p>
          </Show>
          <Show when={!trashRequest()}>
            <p role="status" class="shrink-0 truncate text-xs" title={status()?.message}>
              {preparingDefaults() && status()?.phase === 'idle'
                ? 'Preparing default selection from saved duplicate groups…'
                : status()?.message}
            </p>
          </Show>
          <Show when={preparingDefaults()}>
            <Show
              when={
                (status()?.phase === 'review' || status()?.phase === 'stopping') &&
                status()?.selection
              }
              fallback={
                <progress aria-label="Preparing duplicate selection" class="h-2 w-full shrink-0" />
              }
            >
              {(progress) => (
                <progress
                  aria-label="Preparing duplicate selection"
                  class="h-2 w-full shrink-0"
                  max={Math.max(1, progress().total)}
                  value={progress().done}
                />
              )}
            </Show>
          </Show>
          <Show when={status()?.scan?.lastError}>
            <p class="shrink-0 truncate text-xs text-amber-200" title={status()!.scan!.lastError}>
              Last scan error: {status()!.scan!.lastError}
            </p>
          </Show>
          <Show when={status()?.currentFile}>
            <p
              class="shrink-0 truncate text-xs text-[var(--text-muted)]"
              title={status()!.currentFile}
            >
              {status()!.currentFile}
            </p>
          </Show>
          <div class="flex shrink-0 flex-wrap items-center gap-2 text-sm">
            <strong id="duplicates-group-range">
              {page().total
                ? (page().offset + 1).toLocaleString() +
                  '–' +
                  (page().offset + page().groups.length).toLocaleString()
                : '0'}{' '}
              / {page().total.toLocaleString()} groups
            </strong>
            <label class="flex items-center gap-1">
              Groups/page{' '}
              <select
                id="duplicates-page-size"
                aria-label="Duplicate groups per page"
                value={pageSize()}
                disabled={browsingBusy()}
                class="rounded border border-[var(--border-color)] bg-[var(--bg-input)] px-1 py-0.5"
                onChange={(event) => void load(0, Number(event.currentTarget.value))}
              >
                <For each={[20, 50, MAX_DUPLICATE_PAGE_SIZE]}>
                  {(size) => <option value={size}>{size}</option>}
                </For>
              </select>
            </label>
            <Button
              size="xs"
              disabled={browsingBusy() || page().offset === 0}
              aria-label="First duplicate page"
              onClick={() => goToPage(1)}
            >
              «
            </Button>
            <Button
              size="xs"
              disabled={browsingBusy() || page().offset === 0}
              aria-label="Previous duplicate page"
              onClick={() => goToPage(Math.floor(page().offset / pageSize()))}
            >
              ‹
            </Button>
            <label class="flex items-center gap-1">
              Page{' '}
              <input
                id="duplicates-page-number"
                aria-label="Duplicate page number"
                type="number"
                min={1}
                max={totalPages()}
                value={Math.floor(page().offset / pageSize()) + 1}
                disabled={browsingBusy()}
                class="w-14 rounded border border-[var(--border-color)] bg-[var(--bg-input)] px-1 py-0.5"
                onChange={(event) => goToPage(Number(event.currentTarget.value))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    goToPage(Number(event.currentTarget.value))
                  }
                }}
              />{' '}
              / {totalPages().toLocaleString()}
            </label>
            <Button
              size="xs"
              disabled={browsingBusy() || page().offset + page().groups.length >= page().total}
              aria-label="Next duplicate page"
              onClick={() => goToPage(Math.floor(page().offset / pageSize()) + 2)}
            >
              ›
            </Button>
            <Button
              size="xs"
              disabled={browsingBusy() || page().offset + page().groups.length >= page().total}
              aria-label="Last duplicate page"
              onClick={() => goToPage(totalPages())}
            >
              »
            </Button>
          </div>
          <div class="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              id="duplicates-select-page-extras"
              size="xs"
              disabled={
                reviewBusy() || !page().groups.length || selected().size >= MAX_DUPLICATE_SELECTION
              }
              title="Select displayed extra copies only. Keep the first unchecked displayed copy in each group; preserve existing choices."
              onClick={() => selectExtras(page().groups)}
            >
              Select page extras
            </Button>
            <Button
              size="xs"
              disabled={reviewBusy() || !settings()?.online}
              title="Read current file modification dates and reset the selection across every page, keeping the newest copy in each group."
              onClick={() => {
                setError('')
                void refresh(true).catch((cause) => {
                  if (alive) setError(String(cause))
                })
              }}
            >
              Reset to newest
            </Button>
            <Button size="xs" disabled={reviewBusy() || !selected().size} onClick={clearPage}>
              Clear page
            </Button>
            <span class="text-xs text-[var(--text-muted)]">
              {displayedCopies().toLocaleString()} copies displayed
            </span>
            <Show when={loadingPage()}>
              <span role="status" class="text-xs text-[var(--text-muted)]">
                Loading copies… {memberPages().size} / {page().groups.length} groups
              </span>
            </Show>
          </div>
          <div
            ref={tableWrap}
            id="duplicates-review-table"
            aria-busy={loadingPage()}
            class="dcc-scroll min-h-0 flex-1 overflow-auto rounded-[3px] border border-[var(--border-color)]"
          >
            <table class="w-full min-w-[880px] table-fixed border-collapse text-[13px] leading-[18px]">
              <colgroup>
                <col style={{ width: '36px' }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '20%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '48px' }} />
                <col style={{ width: '13%' }} />
                <col />
              </colgroup>
              <thead class="sticky top-0 z-10 bg-[var(--bg-panel-header)] text-left text-xs text-[var(--text-muted)]">
                <tr>
                  <For
                    each={[
                      'Trash',
                      'Filename',
                      'Description',
                      'Category',
                      'Library',
                      'Source',
                      'Pop.',
                      'Modified',
                      'Path'
                    ]}
                  >
                    {(label) => (
                      <th
                        scope="col"
                        class="border-b border-[var(--border-color)] px-1 py-1 font-medium"
                      >
                        {label}
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <For each={page().groups}>
                {(group, index) => <Group group={group} number={page().offset + index() + 1} />}
              </For>
            </table>
            <Show when={!page().groups.length}>
              <p class="p-3 text-sm text-[var(--text-muted)]">
                {loadingPage()
                  ? 'Loading groups…'
                  : 'No duplicate groups available. Run or resume the scan.'}
              </p>
            </Show>
          </div>
          <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border-color)] pt-2">
            <strong id="duplicates-selected-count" class="text-sm tabular-nums">
              {selected().size.toLocaleString()} selected across pages
            </strong>
            <button
              type="button"
              class="text-xs underline disabled:opacity-40"
              disabled={reviewBusy() || !selected().size}
              onClick={() => setSelected(new Map())}
            >
              Clear selection
            </button>
            <Show when={selected().size > DUPLICATE_TRASH_BATCH_SIZE}>
              <Button
                id="duplicates-trash-batch"
                size="xs"
                class="ml-auto border-red-800! bg-red-900! text-white! hover:bg-red-800!"
                disabled={
                  reviewBusy() ||
                  !settings()!.online ||
                  window.electron.process.platform !== 'darwin'
                }
                title="Prepare and send only the next 100 selected sounds to macOS Trash after confirmation; retain the remaining selection."
                onClick={() => void trash(DUPLICATE_TRASH_BATCH_SIZE)}
              >
                Send next 100 selected
              </Button>
            </Show>
            <Button
              id="duplicates-trash"
              size="xs"
              class="ml-auto border-red-800! bg-red-900! text-white! hover:bg-red-800!"
              disabled={
                reviewBusy() ||
                !selected().size ||
                !settings()!.online ||
                window.electron.process.platform !== 'darwin'
              }
              onClick={() => void trash()}
            >
              {selected().size > DUPLICATE_TRASH_BATCH_SIZE
                ? 'Send all ' + selected().size.toLocaleString() + ' selected'
                : 'Send selected to Mac OS Trashcan'}
            </Button>
            <p class="w-full text-xs text-[var(--text-muted)]">
              Defaults select all extra copies and keep the newest modification date unchecked.
              Review before Trash. Maximum {MAX_DUPLICATE_SELECTION.toLocaleString()} sounds per
              operation.
            </p>
          </div>
        </Show>
      </Show>
      <Show when={message()}>
        <p role="status" class="shrink-0 text-sm">
          {message()}
        </p>
      </Show>
      <Show when={movedPaths().length}>
        <details class="max-h-24 shrink-0 overflow-auto">
          <summary class="text-sm">Files sent to Trash</summary>
          <For each={movedPaths()}>{(path) => <p class="break-all text-xs">{path}</p>}</For>
        </details>
      </Show>
      <Show when={error()}>
        <p
          role="alert"
          class="max-h-24 shrink-0 overflow-auto whitespace-pre-wrap break-words text-sm text-red-300"
        >
          {error()}
        </p>
      </Show>
    </section>
  )
}
