import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { Button } from './ui/Button'
import {
  BATCH_FIELDS,
  validateBatchOperations,
  type BatchField,
  type BatchOperation,
  type BatchMetadataPage,
  type BatchMetadataSelection,
  type BatchMetadataStatus
} from '../../../shared/batchMetadata'

const labels: Record<BatchField, string> = {
  description: 'Description',
  category: 'Category',
  library: 'Library',
  source: 'Source',
  filename: 'Filename'
}
const control =
  'rounded-[3px] border border-[var(--border-color)] bg-[var(--bg-input)] px-2 py-1 text-[var(--text-main)] disabled:opacity-50'
function FieldSelect(props: {
  value: BatchField
  onChange: (field: BatchField) => void
  label: string
  disabled: boolean
}): JSX.Element {
  return (
    <select
      class={control}
      aria-label={props.label}
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.currentTarget.value as BatchField)}
    >
      <For each={BATCH_FIELDS}>{(field) => <option value={field}>{labels[field]}</option>}</For>
    </select>
  )
}
function describe(operation: BatchOperation): string {
  if (operation.kind === 'set') return `Set ${labels[operation.field]} to “${operation.value}”`
  if (operation.kind === 'text')
    return `${operation.mode === 'append' ? 'Append' : 'Prepend'} “${operation.value}” to ${labels[operation.field]}`
  if (operation.kind === 'copy')
    return `${operation.mode} ${labels[operation.from]} to ${labels[operation.field]}`
  if (operation.kind === 'number')
    return `Add # from ${operation.start}, format ${'0'.repeat(operation.width)}, to ${labels[operation.field]}`
  return `Remove ${operation.count} characters from ${operation.side} of ${labels[operation.field]}`
}

export default function BatchMetadataEditor(props: {
  selection: BatchMetadataSelection
  onClose: () => void
  onSaved: () => void
}): JSX.Element {
  const id = crypto.randomUUID()
  let dialog: HTMLDialogElement | undefined
  let disposed = false,
    closing = false,
    pageVersion = 0
  const [status, setStatus] = createSignal<BatchMetadataStatus>({
    id,
    phase: 'reading',
    total: props.selection.ids.length,
    physical: 0,
    done: 0,
    changed: 0,
    errors: 0,
    saved: 0,
    message: 'Reading selected file metadata…'
  })
  const [operations, setOperations] = createSignal<BatchOperation[]>([])
  const [page, setPage] = createSignal<BatchMetadataPage>()
  const [offset, setOffset] = createSignal(0)
  const [filter, setFilter] = createSignal<'all' | 'changed' | 'errors'>('all')
  const [field, setField] = createSignal<BatchField>('description')
  const [error, setError] = createSignal('')
  const [busy, setBusy] = createSignal(true)
  const [previewReady, setPreviewReady] = createSignal(false)
  const [stopping, setStopping] = createSignal(false)
  const [assignmentField, setAssignmentField] = createSignal<BatchField>('description'),
    [assignmentText, setAssignmentText] = createSignal('')
  const [textField, setTextField] = createSignal<BatchField>('category'),
    [text, setText] = createSignal('')
  const [textMode, setTextMode] = createSignal<'append' | 'prepend'>('append')
  const [copyFrom, setCopyFrom] = createSignal<BatchField>('filename'),
    [copyTo, setCopyTo] = createSignal<BatchField>('description')
  const [copyMode, setCopyMode] = createSignal<'copy' | 'append' | 'prepend'>('copy')
  const [start, setStart] = createSignal(0),
    [width, setWidth] = createSignal(3),
    [numberField, setNumberField] = createSignal<BatchField>('source')
  const [removeField, setRemoveField] = createSignal<BatchField>('description'),
    [count, setCount] = createSignal(0)
  const [side, setSide] = createSignal<'beginning' | 'end'>('beginning')
  const toolsDisabled = (): boolean => busy() || status().saved > 0 || status().phase === 'complete'
  const message = (error: unknown): string =>
    error instanceof Error
      ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      : String(error)

  async function loadPage(nextOffset = offset(), nextFilter = filter()): Promise<void> {
    const version = ++pageVersion
    try {
      const result = await window.api.metadataBatchPage(id, nextOffset, nextFilter)
      if (!disposed && !closing && version === pageVersion) {
        setOffset(nextOffset)
        setFilter(nextFilter)
        setPage(result)
        setStatus(result.status)
      }
    } catch (error) {
      if (!disposed && !closing) setError(message(error))
    }
  }
  async function update(next: BatchOperation[]): Promise<void> {
    if (toolsDisabled()) return
    try {
      validateBatchOperations(next)
    } catch (error) {
      setError(message(error))
      return
    }
    setPreviewReady(false)
    setBusy(true)
    setError('')
    setOperations(next)
    pageVersion++
    try {
      const result = await window.api.previewMetadataBatch(id, next)
      setStatus(result)
      setPreviewReady(result.phase === 'ready')
      await loadPage(0)
    } catch (error) {
      if (!disposed) setError(message(error))
    } finally {
      if (!disposed) setBusy(false)
    }
  }
  function add(operation: BatchOperation, event: SubmitEvent): void {
    event.preventDefault()
    setField(operation.field)
    void update([...operations(), operation])
  }
  async function close(): Promise<void> {
    if (closing || status().phase === 'saving') return
    closing = true
    setBusy(true)
    try {
      const final = await window.api.closeMetadataBatch(id)
      if (final?.saved) props.onSaved()
      else props.onClose()
    } catch (error) {
      if (!disposed) {
        setError(message(error))
        setBusy(false)
        closing = false
      }
    }
  }
  async function save(): Promise<void> {
    if (
      !previewReady() ||
      busy() ||
      status().errors ||
      !status().changed ||
      status().changed === status().saved
    )
      return
    setBusy(true)
    setError('')
    setStopping(false)
    try {
      const result = await window.api.saveMetadataBatch(id)
      if (!disposed) {
        setStatus(result)
        await loadPage()
      }
    } catch (error) {
      if (!disposed) setError(message(error))
    } finally {
      if (!disposed) {
        setBusy(false)
        setStopping(false)
      }
    }
  }
  function stop(): void {
    setStopping(true)
    void window.api.stopMetadataBatch(id).catch((error) => {
      if (!disposed) setError(message(error))
    })
  }
  onMount(() => {
    dialog?.showModal()
    const unsubscribe = window.api.onMetadataBatchProgress((current) => {
      if (!disposed && current.id === id) setStatus(current)
    })
    onCleanup(unsubscribe)
    void window.api
      .createMetadataBatch(id, props.selection)
      .then(async (current) => {
        if (disposed || closing) return
        setStatus(current)
        await loadPage(0)
        if (!disposed) setBusy(false)
      })
      .catch((error) => {
        if (!disposed && !closing) {
          setError(message(error))
          setBusy(false)
        }
      })
  })
  onCleanup(() => {
    disposed = true
    dialog?.close()
    if (!closing) void window.api.closeMetadataBatch(id).catch(console.error)
  })

  return (
    <dialog
      ref={dialog}
      id="batch-metadata-editor"
      aria-labelledby="batch-metadata-title"
      class="m-auto w-[1120px] max-w-[96vw] max-h-[94vh] overflow-hidden rounded-[var(--ui-radius)] border border-[var(--border-color)] bg-[var(--bg-panel)] p-0 text-[var(--text-main)] shadow-2xl backdrop:bg-black/75"
      onCancel={(event) => {
        event.preventDefault()
        if (status().phase !== 'saving') void close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div class="flex flex-col max-h-[94vh]">
        <header class="shrink-0 border-b border-[var(--border-color)] bg-[var(--bg-panel-header)] px-4 py-3">
          <h2 id="batch-metadata-title" class="font-semibold">
            Batch Edit Metadata
          </h2>
          <p class="text-sm text-[var(--text-muted)]">
            {status().total.toLocaleString()} sounds · {status().physical.toLocaleString()} WAV/BWF
            files · Initial library sort order is frozen.
          </p>
        </header>
        <div class="flex flex-col gap-3 p-4 overflow-y-auto min-h-0">
          <p class="text-sm text-[var(--text-muted)]">
            OK updates the preview only. Save writes to the originals. Filename renames files;
            extensions and split channel suffixes are preserved.
          </p>
          <div class="flex flex-col gap-2" id="batch-tools">
            <form
              class="flex flex-wrap items-center gap-2"
              onSubmit={(event) =>
                add({ kind: 'set', field: assignmentField(), value: assignmentText() }, event)
              }
            >
              <span class="w-14">Set</span>
              <FieldSelect
                value={assignmentField()}
                onChange={setAssignmentField}
                label="Set field"
                disabled={toolsDisabled()}
              />
              <span>to</span>
              <input
                class={`${control} flex-1 min-w-32`}
                aria-label="Set text"
                value={assignmentText()}
                disabled={toolsDisabled()}
                onInput={(e) => setAssignmentText(e.currentTarget.value)}
              />
              <Button type="submit" size="xs" disabled={toolsDisabled()}>
                OK
              </Button>
            </form>
            <form
              class="flex flex-wrap items-center gap-2"
              onSubmit={(event) =>
                add({ kind: 'text', field: textField(), value: text(), mode: textMode() }, event)
              }
            >
              <select
                class={control}
                aria-label="Text operation"
                value={textMode()}
                disabled={toolsDisabled()}
                onChange={(e) => setTextMode(e.currentTarget.value as 'append' | 'prepend')}
              >
                <option value="append">Append</option>
                <option value="prepend">Prepend</option>
              </select>
              <input
                class={`${control} flex-1 min-w-32`}
                aria-label="Text to add"
                value={text()}
                disabled={toolsDisabled()}
                onInput={(e) => setText(e.currentTarget.value)}
              />
              <span>to</span>
              <FieldSelect
                value={textField()}
                onChange={setTextField}
                label="Text destination"
                disabled={toolsDisabled()}
              />
              <Button type="submit" size="xs" disabled={toolsDisabled()}>
                OK
              </Button>
            </form>
            <form
              class="flex flex-wrap items-center gap-2"
              onSubmit={(event) =>
                add({ kind: 'copy', field: copyTo(), from: copyFrom(), mode: copyMode() }, event)
              }
            >
              <select
                class={control}
                aria-label="Copy operation"
                value={copyMode()}
                disabled={toolsDisabled()}
                onChange={(e) =>
                  setCopyMode(e.currentTarget.value as 'copy' | 'append' | 'prepend')
                }
              >
                <option value="copy">Copy</option>
                <option value="append">Append</option>
                <option value="prepend">Prepend</option>
              </select>
              <FieldSelect
                value={copyFrom()}
                onChange={setCopyFrom}
                label="Copy source"
                disabled={toolsDisabled()}
              />
              <span>to</span>
              <FieldSelect
                value={copyTo()}
                onChange={setCopyTo}
                label="Copy destination"
                disabled={toolsDisabled()}
              />
              <Button type="submit" size="xs" disabled={toolsDisabled()}>
                OK
              </Button>
            </form>
            <form
              class="flex flex-wrap items-center gap-2"
              onSubmit={(event) =>
                add({ kind: 'number', field: numberField(), start: start(), width: width() }, event)
              }
            >
              <span>Add #</span>
              <input
                class={`${control} w-24`}
                aria-label="Number start"
                type="number"
                min={0}
                step={1}
                value={start()}
                disabled={toolsDisabled()}
                onInput={(e) => setStart(Number(e.currentTarget.value))}
              />
              <select
                class={control}
                aria-label="Number format"
                value={width()}
                disabled={toolsDisabled()}
                onChange={(e) => setWidth(Number(e.currentTarget.value))}
              >
                <For each={[1, 2, 3, 4]}>
                  {(digits) => <option value={digits}>{'0'.repeat(digits)}</option>}
                </For>
              </select>
              <span>to</span>
              <FieldSelect
                value={numberField()}
                onChange={setNumberField}
                label="Number destination"
                disabled={toolsDisabled()}
              />
              <Button type="submit" size="xs" disabled={toolsDisabled()}>
                OK
              </Button>
              <span class="text-xs text-[var(--text-muted)]">
                Appended without a separator: SRC000, SRC001…
              </span>
            </form>
            <form
              class="flex flex-wrap items-center gap-2"
              onSubmit={(event) =>
                add({ kind: 'remove', field: removeField(), count: count(), side: side() }, event)
              }
            >
              <span>Remove</span>
              <input
                class={`${control} w-20`}
                aria-label="Characters to remove"
                type="number"
                min={0}
                step={1}
                value={count()}
                disabled={toolsDisabled()}
                onInput={(e) => setCount(Number(e.currentTarget.value))}
              />
              <span>characters</span>
              <select
                class={control}
                aria-label="Remove from"
                value={side()}
                disabled={toolsDisabled()}
                onChange={(e) => setSide(e.currentTarget.value as 'beginning' | 'end')}
              >
                <option value="beginning">From Beginning</option>
                <option value="end">From End</option>
              </select>
              <span>of</span>
              <FieldSelect
                value={removeField()}
                onChange={setRemoveField}
                label="Removal field"
                disabled={toolsDisabled()}
              />
              <Button type="submit" size="xs" disabled={toolsDisabled()}>
                OK
              </Button>
            </form>
          </div>
          <Show when={operations().length}>
            <ol class="max-h-28 overflow-y-auto border-y border-[var(--border-color)] py-1 text-sm">
              <For each={operations()}>
                {(operation, index) => (
                  <li class="flex items-center justify-between gap-2 py-1">
                    <span>
                      {index() + 1}. {describe(operation)}
                    </span>
                    <button
                      type="button"
                      class="px-2 hover:text-white disabled:opacity-40"
                      disabled={toolsDisabled()}
                      aria-label={`Remove operation ${index() + 1}`}
                      onClick={() => void update(operations().filter((_, i) => i !== index()))}
                    >
                      ×
                    </button>
                  </li>
                )}
              </For>
            </ol>
          </Show>
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <Button
              size="xs"
              disabled={toolsDisabled() || !operations().length}
              onClick={() => void update(operations().slice(0, -1))}
            >
              Undo
            </Button>
            <Button
              size="xs"
              disabled={toolsDisabled() || !operations().length}
              onClick={() => void update([])}
            >
              Reset
            </Button>
            <Button
              size="xs"
              disabled={toolsDisabled() || !operations().length}
              onClick={() => void update(operations())}
            >
              Refresh Preview
            </Button>
            <span class="ml-auto">
              {status().changed.toLocaleString()} changed · {status().errors.toLocaleString()}{' '}
              errors · {status().saved.toLocaleString()} saved
            </span>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <label>
              Preview{' '}
              <FieldSelect
                value={field()}
                onChange={setField}
                label="Preview field"
                disabled={false}
              />
            </label>
            <select
              class={control}
              aria-label="Preview filter"
              value={filter()}
              disabled={busy()}
              onChange={(event) =>
                void loadPage(0, event.currentTarget.value as 'all' | 'changed' | 'errors')
              }
            >
              <option value="all">All sounds</option>
              <option value="changed">Changed only</option>
              <option value="errors">Errors only</option>
            </select>
          </div>
          <div class="overflow-auto max-h-[32vh] min-h-24 border border-[var(--border-color)]">
            <table class="w-full table-fixed text-sm" id="batch-preview-table">
              <thead class="sticky top-0 bg-[var(--bg-panel-header)]">
                <tr>
                  <th class="w-[25%] p-2 text-left">File</th>
                  <th class="w-[30%] p-2 text-left">Before</th>
                  <th class="w-[30%] p-2 text-left">After</th>
                  <th class="w-[15%] p-2 text-left">Status</th>
                </tr>
              </thead>
              <tbody>
                <For each={page()?.rows}>
                  {(row) => (
                    <tr class="border-t border-[var(--border-color)] align-top">
                      <td class="p-2 break-words" title={row.path}>
                        {row.filename}
                        <Show when={row.before.filename !== row.after.filename && row.members}>
                          <details>
                            <summary class="cursor-pointer text-[var(--text-muted)]">
                              File renames
                            </summary>
                            <For each={row.members}>
                              {(member) => (
                                <div class="text-xs break-all">
                                  {member.before.replaceAll('\\', '/').split('/').pop()} →{' '}
                                  {member.after.replaceAll('\\', '/').split('/').pop()}
                                </div>
                              )}
                            </For>
                          </details>
                        </Show>
                      </td>
                      <td class="p-2 whitespace-pre-wrap break-words text-[var(--text-muted)]">
                        {row.before[field()] || '∅'}
                      </td>
                      <td
                        class="p-2 whitespace-pre-wrap break-words"
                        classList={{
                          'text-white font-semibold': row.before[field()] !== row.after[field()]
                        }}
                      >
                        {row.after[field()] || '∅'}
                      </td>
                      <td
                        class="p-2 break-words"
                        classList={{ 'text-red-300': !!row.error }}
                        title={row.error}
                      >
                        {row.error || (row.saved ? 'Saved' : row.changed ? 'Changed' : 'Unchanged')}
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
          <div class="flex items-center gap-2 text-sm">
            <Button
              size="xs"
              disabled={busy() || offset() === 0}
              onClick={() => void loadPage(Math.max(0, offset() - 100))}
            >
              Previous
            </Button>
            <span>
              {page()?.count
                ? `${offset() + 1}–${Math.min(offset() + 100, page()!.count)} / ${page()!.count}`
                : '0 results'}
            </span>
            <Button
              size="xs"
              disabled={busy() || offset() + 100 >= (page()?.count ?? 0)}
              onClick={() => void loadPage(offset() + 100)}
            >
              Next
            </Button>
          </div>
          <p role="status" class="text-sm text-[var(--text-muted)]">
            {status().message}{' '}
            <Show when={busy()}>
              ({status().done.toLocaleString()} /{' '}
              {(status().phase === 'saving' ? status().changed : status().total).toLocaleString()})
            </Show>
          </p>
          <Show when={busy()}>
            <div class="h-1 overflow-hidden rounded bg-[var(--bg-input)]" aria-hidden="true">
              <div
                class="h-full bg-[var(--accent-color)]"
                style={{
                  width: `${Math.min(
                    100,
                    (100 * status().done) /
                      Math.max(1, status().phase === 'saving' ? status().changed : status().total)
                  )}%`
                }}
              />
            </div>
          </Show>
          <Show when={error()}>
            <p role="alert" class="text-sm text-red-300 whitespace-pre-wrap">
              {error()}
            </p>
          </Show>
        </div>
        <footer class="flex flex-wrap items-center justify-end gap-2 shrink-0 border-t border-[var(--border-color)] bg-[var(--bg-panel-header)] px-4 py-3">
          <span class="mr-auto text-xs text-[var(--text-muted)]">
            Save processes one sound at a time. Stop keeps completed sounds saved.
          </span>
          <Show when={status().phase === 'saving'}>
            <Button disabled={stopping()} onClick={stop}>
              {stopping() ? 'Stopping…' : 'Stop'}
            </Button>
          </Show>
          <Button disabled={status().phase === 'saving' || closing} onClick={() => void close()}>
            {status().saved || status().phase === 'complete' ? 'Close' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            disabled={
              !previewReady() ||
              busy() ||
              !!status().errors ||
              status().changed <= status().saved ||
              status().phase === 'complete'
            }
            onClick={() => void save()}
          >
            {status().saved ? 'Save remaining' : 'Save'}
          </Button>
        </footer>
      </div>
    </dialog>
  )
}
