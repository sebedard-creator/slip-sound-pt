import { For, Show } from 'solid-js'
import type { CatalogView, RecentEntry } from '../../../../preload'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { FolderOpenIcon, Trash2Icon } from '../icons'

export function LocalLibraries(props: {
  libraries: RecentEntry[]
  current: CatalogView | null
  busy: boolean
  onAdd: () => void
  onOpen: (folder: string) => void
  onRemove: (folder: string) => void
  onReconnect: () => void
  onReindex: () => void
  onClose: () => void
}) {
  return (
    <section id="local-libraries-manager" class="w-full max-w-4xl mx-auto p-6 flex flex-col gap-4">
      <div class="flex items-center justify-between gap-3">
        <h1 class="text-lg font-semibold">Browse Local Libraries</h1>
        <Button
          id="libraries-add"
          variant="primary"
          disabled={props.busy}
          onClick={props.onAdd}
          icon={<FolderOpenIcon size={15} />}
        >
          Add or Open Local Library
        </Button>
      </div>
      <h2 class="font-semibold">Local Libraries</h2>
      <Show
        when={props.libraries.length}
        fallback={<p class="text-[var(--text-muted)]">Add a local library to begin.</p>}
      >
        <div class="flex flex-col gap-2">
          <For each={props.libraries}>
            {(entry) => (
              <div class="flex items-center gap-3 border border-[var(--border-color)] bg-[var(--bg-panel)] rounded-[3px] px-3 py-2">
                <div class="flex-1 min-w-0">
                  <p class="font-medium truncate" title={entry.folder}>
                    {entry.folder}
                  </p>
                  <Show when={props.current?.folder === entry.folder}>
                    <p class="text-sm text-[var(--text-muted)]">
                      Active · {props.current?.count.toLocaleString()} sounds ·{' '}
                      {props.current?.online ? 'Online' : 'Offline'}
                    </p>
                  </Show>
                </div>
                <Button disabled={props.busy} onClick={() => props.onOpen(entry.folder)}>
                  Open
                </Button>
                <IconButton
                  disabled={props.busy}
                  aria-label={`Remove local library ${entry.folder}`}
                  tooltip="Remove local library…"
                  onClick={() => props.onRemove(entry.folder)}
                >
                  <Trash2Icon size={14} />
                </IconButton>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.current}>
        <div class="flex flex-wrap items-center gap-2 border-t border-[var(--border-color)] pt-3">
          <span class="text-[var(--text-muted)]">Active library:</span>
          <Button disabled={props.busy} onClick={props.onReconnect}>
            Reconnect source…
          </Button>
          <Button disabled={props.busy || !props.current?.online} onClick={props.onReindex}>
            Reindex Library
          </Button>
          <Button disabled={props.busy} onClick={props.onClose}>
            Close Library
          </Button>
        </div>
      </Show>
    </section>
  )
}
