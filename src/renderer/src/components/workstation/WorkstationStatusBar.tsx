import { Show } from 'solid-js'
import type { SoundRow } from '../../../../preload/index'
import { Badge } from '../ui/Badge'
import { IconButton } from '../ui/IconButton'
import { DatabaseIcon, FileAudioIcon, HelpCircleIcon, ZapIcon } from '../icons'

export interface WorkstationStatusBarProps {
  folder: { folder: string; count: number } | null
  resultsCount: number
  matchingCount: number
  multiSelectedCount: number
  selectionProgress?: { done: number; total: number }
  autoPlay: boolean
  onToggleAutoPlay: () => void
  onOpenHelp: () => void
  selectedRow: SoundRow | null
}

export function WorkstationStatusBar(props: WorkstationStatusBarProps) {
  return (
    <footer
      id="workstation-status-bar"
      class="h-8 min-h-[32px] bg-[var(--bg-panel-header)] border-t border-[var(--border-color)] px-3 flex items-center justify-between text-md text-[var(--text-muted)] select-none shrink-0"
    >
      {/* Left Section: Library and Count Info */}
      <div id="status-bar-left-section" class="flex items-center gap-3 min-w-0 flex-1">
        <Show when={props.selectedRow}>
          <div
            id="status-bar-filename"
            class="flex items-center gap-1.5 min-w-0 max-w-[30vw] text-[var(--text-main)] font-medium"
            title={props.selectedRow!.path}
          >
            <FileAudioIcon size={12} class="shrink-0 text-[var(--accent-color)]" />
            <span class="truncate">{props.selectedRow!.filename}</span>
          </div>
        </Show>
        <Show
          when={props.folder}
          fallback={
            <div
              id="status-bar-ready-indicator"
              class="flex items-center gap-1.5 text-md text-[var(--text-muted)]"
            >
              <DatabaseIcon size={12} />
              <span>Ready</span>
            </div>
          }
        >
          <div
            id="status-bar-folder-label"
            class="flex items-center gap-1.5 min-w-0 text-md text-[var(--text-main)] font-medium"
            title={props.folder!.folder}
          >
            <DatabaseIcon size={12} class="text-[var(--accent-color)]" />
            <span class="max-w-[200px] truncate">
              {props.folder!.folder.split(/[/\\]/).pop() || props.folder!.folder}
            </span>
          </div>

          {/* The search box shows how many match; this is the library's size. */}
          <div
            id="status-bar-total-sounds"
            class="text-md text-[var(--text-muted)] tabular-nums shrink-0"
          >
            <span>{props.folder!.count.toLocaleString()} sounds</span>
          </div>

          <Show when={props.matchingCount !== props.folder!.count}>
            <Badge id="status-bar-filtered-badge" variant="accent" class="text-md py-0 px-1.5">
              Filtered
            </Badge>
          </Show>

          <Show when={props.selectionProgress}>
            {(progress) => (
              <span
                role="status"
                class="tabular-nums truncate"
                title="Press Escape to cancel selection"
              >
                Selecting {progress().done.toLocaleString()} / {progress().total.toLocaleString()} ·
                Esc
              </span>
            )}
          </Show>

          <Show when={props.multiSelectedCount > 0}>
            <Badge
              id="status-bar-selected-badge"
              variant="accent"
              class="text-md py-0 px-1.5 font-bold"
            >
              {props.multiSelectedCount} selected
            </Badge>
          </Show>
        </Show>
      </div>

      {/* Right Section: Toggles & Sound Specs */}
      <div id="status-bar-right-section" class="flex items-center gap-2 shrink-0">
        <button
          id="status-bar-autoplay-btn"
          type="button"
          class="h-7 min-h-[28px] px-2.5 rounded-[3px] border text-md flex items-center gap-1.5 font-medium transition-colors cursor-pointer"
          classList={{
            'bg-[var(--accent-color)]/15 border-[var(--accent-color)]/40 text-[var(--text-main)]':
              props.autoPlay,
            'bg-[var(--bg-input)] border-[var(--border-color)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-panel)]':
              !props.autoPlay
          }}
          onClick={props.onToggleAutoPlay}
          aria-label={`Auto-play ${props.autoPlay ? 'on' : 'off'}`}
          aria-pressed={props.autoPlay}
          title={`Toggle Auto-play on select (Alt+A). Currently: ${props.autoPlay ? 'ON' : 'OFF'}`}
        >
          <ZapIcon
            size={12}
            class={props.autoPlay ? 'text-[var(--accent-color)]' : 'text-zinc-500'}
          />
          <span class="hidden xl:inline">Auto-play: {props.autoPlay ? 'ON' : 'OFF'}</span>
        </button>
        <IconButton
          id="status-bar-quick-help-btn"
          size="xs"
          aria-label="Quick Help"
          aria-haspopup="dialog"
          tooltip="Quick Help (? / F1)"
          onClick={props.onOpenHelp}
        >
          <HelpCircleIcon size={15} />
        </IconButton>
      </div>
    </footer>
  )
}
