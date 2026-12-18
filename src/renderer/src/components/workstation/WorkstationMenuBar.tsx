import { Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { FolderOpen, Folder, FilterX } from 'lucide-solid'
import { SegmentedControl } from '../ui/SegmentedControl'
import { IconButton } from '../ui/IconButton'
import { Button } from '../ui/Button'

export interface WorkstationMenuBarProps {
  navigation: JSX.Element
  macros?: JSX.Element
  libraryVisible: boolean
  hasFolder: boolean
  sessionPath: string | null
  channels: string
  filtersDisabled?: boolean
  hasActiveFilters: boolean
  onOpenFolder: () => void
  onClearFilters: () => void
  onSetChannels: (ch: string) => void
}

export function WorkstationMenuBar(props: WorkstationMenuBarProps) {
  const sessionLabel = (): string => {
    if (!props.sessionPath) return 'No Pro Tools session'
    return props.sessionPath
      .replaceAll('\\', '/')
      .split('/')
      .filter(Boolean)
      .slice(-2)
      .join(' / ')
      .replace(/\.ptx$/i, '')
  }
  return (
    <nav
      id="workstation-menubar"
      classList={{ 'mac-titlebar': window.electron?.process.platform === 'darwin' }}
      class="h-11 min-h-[44px] bg-[var(--bg-panel-header)] border-b border-[var(--border-color)] flex items-center px-3 gap-2 select-none text-md font-sans shrink-0 z-30"
    >
      <nav
        aria-label="Search sources"
        class="flex items-center gap-1 shrink-0"
      >
        {props.navigation}
      </nav>

      <Show when={props.libraryVisible}>
        <div class="h-4 w-px bg-[var(--border-color)] mx-1 shrink-0" />

        {/* Main Integrated Workspace Controls */}
        <div
          id="menubar-controls-group"
          class="flex items-center gap-1 shrink-0 overflow-x-auto whitespace-nowrap [&>*]:shrink-0"
        >
          <Show when={props.hasFolder}>
            {/* Channels Filter Segmented Control */}
            <SegmentedControl
              id="menubar-channels-control"
              value={props.channels}
              disabled={props.filtersDisabled}
              onChange={props.onSetChannels}
              items={[
                { id: '', label: 'All' },
                { id: '1', label: 'Mono' },
                { id: '2', label: 'Stereo' },
                { id: 'poly', label: 'Poly' }
              ]}
              size="xs"
              class="h-7 min-h-[28px]"
            />

            {/* Clear Filters Button */}
            <IconButton
              id="menubar-clear-filters-btn"
              size="xs"
              active={props.hasActiveFilters}
              onClick={props.onClearFilters}
              disabled={!props.hasActiveFilters || props.filtersDisabled}
              tooltip={props.hasActiveFilters ? 'Clear all filters' : 'No active filters'}
            >
              <FilterX size={12} />
            </IconButton>
          </Show>

          <Show when={!props.hasFolder}>
            <Button
              id="menubar-open-folder-btn"
              variant="primary"
              size="xs"
              onClick={props.onOpenFolder}
              icon={<FolderOpen size={12} />}
              title="Add or Open Local Library (Ctrl+O)"
            >
              <span>Open Folder</span>
            </Button>
          </Show>
        </div>
        {props.macros}
      </Show>

      {/* Keep blank toolbar space outside the interactive, scrollable controls. */}
      <div id="menubar-window-drag-area" class="flex-1 min-w-6 self-stretch" aria-hidden="true" />

      {/* Active Pro Tools session */}
      <div
        id="menubar-session-breadcrumb"
        aria-label="Pro Tools session"
        class="h-7 px-2.5 rounded-[3px] flex items-center gap-1.5 text-md font-mono min-w-0 max-w-xs"
        title={props.sessionPath ?? 'No saved Pro Tools session available'}
      >
        <Folder size={13} class="shrink-0" />
        <span class="truncate">{sessionLabel()}</span>
      </div>
    </nav>
  )
}
