import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { SoundRow } from '../../../preload'
import {
  editableMetadata,
  METADATA_FIELDS,
  validateMetadataEdits,
  type EditableMetadata,
  type MetadataField,
  type MetadataSnapshot
} from '../../../shared/metadataEditing'
import { Button } from './ui/Button'

export default function MetadataEditor(props: {
  row: SoundRow
  onClose: () => void
  onSaved: (row: SoundRow) => void
}): JSX.Element {
  let dialog: HTMLDialogElement | undefined
  let disposed = false
  const cached = editableMetadata({
    ...props.row.metadata,
    category: props.row.category === 'Uncategorized' ? '' : props.row.category,
    subcategory: props.row.subcategory ?? undefined
  })
  const [fields, setFields] = createSignal<EditableMetadata>(cached)
  const [snapshot, setSnapshot] = createSignal<MetadataSnapshot>()
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const validation = createMemo(() => {
    try {
      validateMetadataEdits(fields(), snapshot()?.fields)
      return ''
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  })
  const dirty = (): boolean =>
    !!snapshot() &&
    METADATA_FIELDS.some((field) => fields()[field].trim() !== snapshot()!.fields[field])
  const close = (): void => {
    if (!saving()) props.onClose()
  }
  function change(field: MetadataField, value: string): void {
    setFields((current) => ({ ...current, [field]: value }))
    setError('')
  }
  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const current = snapshot()
    if (!current || saving() || !dirty() || validation()) return
    setSaving(true)
    setError('')
    try {
      const row = await window.api.saveMetadata({
        path: current.path,
        version: current.version,
        fields: validateMetadataEdits(fields(), current.fields)
      })
      if (!disposed) props.onSaved(row)
    } catch (error) {
      if (!disposed)
        setError(
          error instanceof Error
            ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
            : String(error)
        )
    } finally {
      if (!disposed) setSaving(false)
    }
  }
  onMount(() => {
    dialog?.showModal()
    void window.api
      .readMetadata(props.row.path)
      .then((current) => {
        if (disposed) return
        setSnapshot(current)
        setFields(current.fields)
        setLoading(false)
      dialog?.querySelector<HTMLElement>('[name="description"]')?.focus()
      })
      .catch((error) => {
        if (disposed) return
        setLoading(false)
        setError(
          error instanceof Error
            ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
            : String(error)
        )
      })
  })
  onCleanup(() => {
    disposed = true
    dialog?.close()
  })
  const inputClass =
    'w-full rounded-[3px] border border-[var(--border-color)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-main)] select-text focus:outline-none focus:border-[var(--accent-color)] disabled:opacity-60'
  const labels: Record<MetadataField, string> = {
    description: 'Description',
    category: 'Category',
    library: 'Library',
    source: 'Source'
  }
  return (
    <dialog
      ref={dialog}
      id="metadata-editor"
      aria-labelledby="metadata-editor-title"
      class="m-auto w-[620px] max-w-[96vw] max-h-[92vh] overflow-y-auto rounded-[var(--ui-radius)] border border-[var(--border-color)] bg-[var(--bg-panel)] p-0 text-[var(--text-main)] shadow-2xl backdrop:bg-black/75"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form onSubmit={(event) => void save(event)}>
        <header class="border-b border-[var(--border-color)] bg-[var(--bg-panel-header)] px-4 py-3">
          <h2 id="metadata-editor-title" class="font-semibold">
            Edit Metadata
          </h2>
          <p class="mt-1 truncate text-sm text-[var(--text-muted)]" title={props.row.path}>
            {props.row.filename}
          </p>
        </header>
        <div class="flex flex-col gap-3 p-4">
          <p class="text-sm text-[var(--text-muted)]">
            Save writes to the original library file. Audio samples are preserved.
          </p>
          <Show when={loading()}>
            <p role="status">Reading file metadata…</p>
          </Show>
          <Show when={(snapshot()?.files ?? 1) > 1}>
            <p class="text-sm text-[var(--text-muted)]">
              Changes apply to all {snapshot()!.files} split channel files.
            </p>
          </Show>
          <For each={METADATA_FIELDS}>
            {(field) => (
              <label class="flex flex-col gap-1">
                <span>{labels[field]}</span>
                <Show
                  when={field === 'description'}
                  fallback={
                    <input
                      name={field}
                      class={inputClass}
                      value={fields()[field]}
                      maxLength={4096}
                      disabled={!snapshot() || saving()}
                      onInput={(event) => change(field, event.currentTarget.value)}
                    />
                  }
                >
                  <textarea
                    name={field}
                    rows={4}
                    class={`${inputClass} resize-y`}
                    value={fields()[field]}
                    disabled={!snapshot() || saving()}
                    onInput={(event) => change(field, event.currentTarget.value)}
                  />
                  <span class="text-xs text-[var(--text-muted)]">
                    BWF description: {new TextEncoder().encode(fields().description).length} / 256
                    UTF-8 bytes
                  </span>
                </Show>
              </label>
            )}
          </For>
          <Show when={error() || validation()}>
            <p role="alert" class="text-sm text-red-300 whitespace-pre-wrap">
              {error() || validation()}
            </p>
          </Show>
          <Show when={saving()}>
            <p role="status" class="text-sm">
              Saving and verifying audio… Large files can take longer.
            </p>
          </Show>
        </div>
        <footer class="flex justify-end gap-2 border-t border-[var(--border-color)] bg-[var(--bg-panel-header)] px-4 py-3">
          <Button type="button" disabled={saving()} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={loading() || saving() || !dirty() || !!validation()}
          >
            {saving() ? 'Saving…' : 'Save'}
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
