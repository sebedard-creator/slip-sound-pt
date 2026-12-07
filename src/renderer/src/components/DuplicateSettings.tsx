import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type {
  DuplicateGroup,
  DuplicateMember,
  DuplicateGroups,
  DuplicateSettings as Settings,
  DuplicateStatus
} from '../../../shared/duplicates'
import { mediaDescription } from '../../../shared/catalog'
import { Button } from './ui/Button'

export default function DuplicateSettings(): JSX.Element {
  const [settings, setSettings] = createSignal<Settings>(),
    [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal(''),
    [message, setMessage] = createSignal('')
  const [movedPaths, setMovedPaths] = createSignal<string[]>([])
  const [page, setPage] = createSignal<DuplicateGroups>({ groups: [], total: 0, offset: 0 })
  const [selected, setSelected] = createSignal(new Map<number, string>())
  let alive = true,
    latest: DuplicateStatus | undefined,
    loadSequence = 0
  const status = (): DuplicateStatus | undefined => settings()?.status ?? undefined
  const running = (): boolean => pending() || (!!status() && status()!.phase !== 'idle')
  const count = (key: string): number =>
    Array.from(selected().values()).filter((group) => group === key).length
  async function load(offset = 0): Promise<void> {
    const seq = ++loadSequence
    try {
      const result = await window.api.duplicateGroups(offset)
      if (alive && seq === loadSequence) setPage(result)
    } catch (cause) {
      if (alive) setError(String(cause))
    }
  }
  async function refresh(): Promise<void> {
    const result = await window.api.getDuplicateSettings()
    if (!alive) return
    setSettings({
      ...result,
      status: latest?.session === result.status?.session ? latest! : result.status
    })
    if (result.library) await load()
  }
  onMount(() => {
    onCleanup(
      window.api.onDuplicateProgress((value) => {
        const previous = status()
        latest = value
        setSettings((current) =>
          current?.library === value.library ? { ...current, status: value } : current
        )
        if (value.phase === 'idle' && previous?.phase === 'scan') void load()
      })
    )
    void refresh().catch((cause) => {
      if (alive) setError(String(cause))
    })
  })
  onCleanup(() => {
    alive = false
    loadSequence++
  })
  async function scan(): Promise<void> {
    setPending(true)
    setError('')
    setMessage('')
    setSelected(new Map())
    try {
      await window.api.scanDuplicates()
      if (alive) await refresh()
    } catch (cause) {
      if (alive) setError(String(cause))
    } finally {
      if (alive) setPending(false)
    }
  }
  async function trash(): Promise<void> {
    const current = status()
    if (!current || !selected().size || running()) return
    setPending(true)
    setError('')
    setMessage('')
    setMovedPaths([])
    try {
      const result = await window.api.trashDuplicates({
        session: current.session,
        ids: [...selected().keys()]
      })
      if (!alive) return
      if (!result.cancelled) {
        setSelected(new Map())
        setMessage(`${result.moved} physical file(s) sent to macOS Trash.`)
        setMovedPaths(result.movedPaths)
        setError(result.failed.join('\n'))
        await refresh()
      } else setMessage('Canceled. No files were moved.')
    } catch (cause) {
      if (alive) setError(String(cause))
    } finally {
      if (alive) setPending(false)
    }
  }
  function toggle(id: number, group: DuplicateGroup, checked: boolean): void {
    if (running() || (checked && (count(group.key) >= group.count - 1 || selected().size >= 10000)))
      return
    setSelected((current) => {
      const next = new Map(current)
      if (checked) next.set(id, group.key)
      else next.delete(id)
      return next
    })
  }
  function Group(props: { group: DuplicateGroup }): JSX.Element {
    const [members, setMembers] = createSignal<DuplicateMember[]>([]),
      [total, setTotal] = createSignal(0),
      [loading, setLoading] = createSignal(false)
    let active = true
    onCleanup(() => {
      active = false
    })
    async function more(): Promise<void> {
      if (loading()) return
      setLoading(true)
      try {
        const result = await window.api.duplicateMembers(props.group.key, members().length)
        if (active) {
          setMembers((rows) => [...rows, ...result.members])
          setTotal(result.total)
        }
      } catch (cause) {
        if (active) setError(String(cause))
      } finally {
        if (active) setLoading(false)
      }
    }
    onMount(() => {
      void more()
    })
    return (
      <section
        class="min-w-0 rounded border border-[var(--border-color)] p-3"
        aria-label="Identical audio group"
      >
        <p class="mb-2 text-sm font-semibold">
          {props.group.count} identical sounds · {props.group.channels} channels ·{' '}
          {props.group.sampleRate} Hz · {(props.group.frames / props.group.sampleRate).toFixed(3)} s
        </p>
        <div class="flex gap-3 overflow-x-auto pb-2">
          <For each={members()}>
            {(member) => (
              <article
                class="w-72 shrink-0 rounded border p-3 text-sm"
                classList={{
                  'border-red-400/60': selected().has(member.row.id),
                  'border-[var(--border-color)]': !selected().has(member.row.id)
                }}
              >
                <label class="mb-3 flex items-start gap-2 font-semibold">
                  <input
                    type="checkbox"
                    aria-label={`Send ${member.row.filename} to Trash`}
                    checked={selected().has(member.row.id)}
                    disabled={
                      running() ||
                      (!selected().has(member.row.id) &&
                        (count(props.group.key) >= props.group.count - 1 ||
                          selected().size >= 10000))
                    }
                    onChange={(event) =>
                      toggle(member.row.id, props.group, event.currentTarget.checked)
                    }
                  />
                  <span>
                    {selected().has(member.row.id) ? 'Selected for Trash' : 'Keep this copy'}
                  </span>
                </label>
                <p class="break-words font-semibold">{member.row.filename}</p>
                <p class="mb-3 break-all text-xs text-[var(--text-muted)]">{member.row.path}</p>
                <dl class="space-y-2 break-words">
                  <For
                    each={[
                      ['Description', mediaDescription(member.row.metadata)],
                      ['Category', member.row.category],
                      ['Library', member.row.metadata?.library],
                      ['Source', member.row.metadata?.source],
                      ['Popularity', String(member.row.popularity)]
                    ]}
                  >
                    {([name, value]) => (
                      <div>
                        <dt class="text-xs text-[var(--text-muted)]">{name}</dt>
                        <dd class="select-text whitespace-pre-wrap">{value || '—'}</dd>
                      </div>
                    )}
                  </For>
                </dl>
                <Show when={member.paths.length > 1}>
                  <details class="mt-3">
                    <summary>{member.paths.length} split-channel files · moved together</summary>
                    <For each={member.paths}>
                      {(path) => <p class="mt-1 break-all text-xs">{path}</p>}
                    </For>
                  </details>
                </Show>
              </article>
            )}
          </For>
        </div>
        <Show when={members().length < total()}>
          <Button disabled={loading() || running()} onClick={() => void more()}>
            More copies
          </Button>
        </Show>
        <p class="mt-2 text-xs text-[var(--text-muted)]">
          At least one complete copy must remain unchecked.
        </p>
      </section>
    )
  }
  return (
    <section
      id="settings-section-duplicates"
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      aria-labelledby="settings-duplicates-title"
    >
      <h3 id="settings-duplicates-title" class="font-semibold">
        Duplicate Finder
      </h3>
      <p class="text-sm text-[var(--text-muted)]">
        Compares every decoded audio sample, in channel order, at the original sample rate.
        Metadata, filenames and encoding do not affect the comparison. This is exact audio matching,
        independent of CLAP similarity.
      </p>
      <Show when={settings()} fallback={<p role="status">Loading…</p>}>
        <Show when={settings()!.library} fallback={<p>Open a Local library first.</p>}>
          <p class="break-all text-sm">
            <strong>Active library:</strong> {settings()!.library}
          </p>
          <div class="flex flex-wrap gap-2">
            <Button
              id="duplicates-scan"
              variant="primary"
              disabled={running() || !settings()!.online}
              onClick={() => void scan()}
            >
              {status()?.scan && !status()?.scan?.complete ? 'Resume scan' : 'Scan library'}
            </Button>
            <Show when={status()?.phase === 'scan' || status()?.phase === 'stopping'}>
              <Button
                id="duplicates-stop"
                disabled={status()?.phase === 'stopping'}
                onClick={() =>
                  void window.api.stopDuplicateScan().catch((cause) => setError(String(cause)))
                }
              >
                Stop scan
              </Button>
            </Show>
            <Button disabled={running()} onClick={() => void load()}>
              Refresh results
            </Button>
          </div>
          <details class="shrink-0 text-xs text-[var(--text-muted)]">
            <summary>Scan, resume and safety</summary>
            <p class="mt-1">
              The first pass reads the full library and can take a long time. Comparisons are
              cached; Stop and Resume retain completed work across restarts. No file is selected for
              Trash automatically. Complete decoded audio is checked again against a retained copy
              before moving each selected sound. Trash moves require native confirmation and have no
              permanent-delete fallback.
            </p>
          </details>
          <Show when={status()?.scan}>
            <Show when={status()?.phase !== 'idle'}>
              <progress
                class="h-2 w-full shrink-0"
                max={Math.max(1, status()!.scan!.total)}
                value={status()!.scan!.done}
              />
            </Show>
            <p class="text-xs tabular-nums">
              {status()!.scan!.done.toLocaleString()} / {status()!.scan!.total.toLocaleString()}{' '}
              sounds checked · {status()!.scan!.reused.toLocaleString()} reused ·{' '}
              {status()!.scan!.failed.toLocaleString()} failed
            </p>
          </Show>
          <p role="status" class="break-words text-sm">
            {status()?.message}
          </p>
          <Show when={status()?.scan?.lastError}>
            <p class="break-all text-xs text-amber-200">
              Last scan error: {status()!.scan!.lastError}
            </p>
          </Show>
          <Show when={status()?.currentFile}>
            <p class="break-all text-xs text-[var(--text-muted)]">{status()!.currentFile}</p>
          </Show>
          <p class="font-semibold">{page().total.toLocaleString()} duplicate group(s)</p>
          <div class="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <For each={page().groups}>{(group) => <Group group={group} />}</For>
          </div>
          <div class="flex items-center gap-2">
            <Button
              disabled={running() || page().offset === 0}
              onClick={() => void load(Math.max(0, page().offset - 10))}
            >
              Previous groups
            </Button>
            <Button
              disabled={running() || page().offset + page().groups.length >= page().total}
              onClick={() => void load(page().offset + 10)}
            >
              Next groups
            </Button>
          </div>
          <div class="shrink-0 border-t border-[var(--border-color)] bg-[var(--bg-panel)] pt-3">
            <p class="mb-2 text-xs text-[var(--text-muted)]">
              {selected().size.toLocaleString()} sound(s) selected. Split sets include every
              channel. Up to 10,000 sounds per operation.
            </p>
            <Button
              id="duplicates-trash"
              class="border-red-800! bg-red-900! text-white! hover:bg-red-800!"
              disabled={
                running() ||
                !selected().size ||
                !settings()!.online ||
                window.electron.process.platform !== 'darwin'
              }
              onClick={() => void trash()}
            >
              Send selected to Mac OS Trashcan
            </Button>
          </div>
        </Show>
      </Show>
      <Show when={message()}>
        <p role="status" class="text-sm">
          {message()}
        </p>
      </Show>
      <Show when={movedPaths().length}>
        <details>
          <summary class="text-sm">Files sent to Trash</summary>
          <For each={movedPaths()}>{(path) => <p class="break-all text-xs">{path}</p>}</For>
        </details>
      </Show>
      <Show when={error()}>
        <p role="alert" class="whitespace-pre-wrap break-words text-sm text-red-300">
          {error()}
        </p>
      </Show>
    </section>
  )
}
