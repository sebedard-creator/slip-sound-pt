import { createSignal, onMount, onCleanup, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { FolderOpen, RefreshCw, X, Settings, HelpCircle, Folder, FilterX } from 'lucide-solid'
import { SegmentedControl } from '../ui/SegmentedControl'
import { IconButton } from '../ui/IconButton'
import { Button } from '../ui/Button'

export interface WorkstationMenuBarProps {
  navigation: JSX.Element
  libraryVisible: boolean
  hasFolder: boolean
  folderName?: string
  hasSelection: boolean
  channels: string
  reindexing: boolean
  hasActiveFilters: boolean
  onOpenLibraries: () => void
  onOpenFolder: () => void
  onReindex: () => void
  onPrepareWaveforms: () => void
  canPrepareWaveforms: boolean
  onCloseFolder: () => void
  onOpenSettings: () => void
  onSelectAll: () => void
  onClearSelection: () => void
  onClearFilters: () => void
  onSetChannels: (ch: string) => void
  onOpenHelp: () => void
}

export function WorkstationMenuBar(props: WorkstationMenuBarProps) {
  const [activeMenu, setActiveMenu] = createSignal<string | null>(null)
  let navRef: HTMLElement | undefined

  function handleClickOutside(e: MouseEvent) {
    if (navRef && !navRef.contains(e.target as Node)) {
      setActiveMenu(null)
    }
  }

  onMount(() => document.addEventListener('mousedown', handleClickOutside))
  onCleanup(() => document.removeEventListener('mousedown', handleClickOutside))

  function handleMenuHover(menuId: string) {
    if (activeMenu() !== null) {
      setActiveMenu(menuId)
    }
  }

  function runAction(action: () => void) {
    setActiveMenu(null)
    action()
  }

  return (
    <nav
      id="workstation-menubar"
      ref={navRef}
      class="h-11 min-h-[44px] bg-[var(--bg-panel-header)] border-b border-[var(--border-color)] flex items-center px-3 gap-2 select-none text-md font-sans shrink-0 z-30"
    >
      {/* Menus Row */}
      <div id="menubar-items-group" class="flex items-center gap-1 shrink-0">
        {/* FILE MENU */}
        <div id="menu-file-container" class="relative">
          <button
            id="menu-trigger-file"
            type="button"
            class={`h-7 min-h-[28px] px-2.5 rounded-[3px] text-md flex items-center font-medium transition-colors cursor-pointer ${
              activeMenu() === 'file'
                ? 'bg-[var(--bg-surface-active)] text-white font-semibold'
                : 'text-[var(--text-main)] hover:bg-white/10'
            }`}
            onClick={() => setActiveMenu(activeMenu() === 'file' ? null : 'file')}
            onMouseEnter={() => handleMenuHover('file')}
          >
            File
          </button>
          <Show when={activeMenu() === 'file'}>
            <div
              id="menu-dropdown-file"
              class="absolute left-0 top-full mt-1 w-72 bg-[var(--bg-panel)] border border-[var(--border-color)] rounded-[3px] shadow-2xl py-1 z-50 text-md flex flex-col font-sans"
            >
              <button
                id="menu-item-libraries"
                type="button"
                class="px-3 py-1.5 text-left hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)]"
                onClick={() => runAction(props.onOpenLibraries)}
              >
                Libraries
              </button>
              <button
                id="menu-item-open-folder"
                type="button"
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left cursor-pointer transition-colors"
                onClick={() => runAction(props.onOpenFolder)}
              >
                <div class="flex items-center gap-2">
                  <FolderOpen size={13} />
                  <span>Add or Open Local Library…</span>
                </div>
                <span class="text-md font-mono opacity-60">Ctrl+O</span>
              </button>

              <button
                id="menu-item-reindex"
                type="button"
                disabled={!props.hasFolder || props.reindexing}
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-colors"
                onClick={() => runAction(props.onReindex)}
              >
                <div class="flex items-center gap-2">
                  <RefreshCw size={13} class={props.reindexing ? 'animate-spin' : ''} />
                  <span>Reindex Library</span>
                </div>
              </button>

              <button
                id="menu-item-prepare-waveforms"
                type="button"
                class="px-3 py-1.5 flex items-center gap-2 text-left hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] disabled:opacity-50 disabled:pointer-events-none"
                disabled={!props.canPrepareWaveforms}
                onClick={() => runAction(props.onPrepareWaveforms)}
              >
                <span>Prepare All Waveforms</span>
              </button>

              <Show when={props.hasFolder}>
                <button
                  id="menu-item-close-folder"
                  type="button"
                  class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left cursor-pointer transition-colors"
                  onClick={() => runAction(props.onCloseFolder)}
                >
                  <div class="flex items-center gap-2">
                    <X size={13} />
                    <span>Close Library</span>
                  </div>
                </button>
              </Show>

              <div class="h-px bg-[var(--border-color)] my-1" />

              <button
                id="menu-item-settings"
                type="button"
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left cursor-pointer transition-colors"
                onClick={() => runAction(props.onOpenSettings)}
              >
                <div class="flex items-center gap-2">
                  <Settings size={13} />
                  <span>Settings & MCP…</span>
                </div>
              </button>
            </div>
          </Show>
        </div>

        {/* EDIT MENU */}
        <div id="menu-edit-container" class="relative">
          <button
            id="menu-trigger-edit"
            type="button"
            class={`h-7 min-h-[28px] px-2.5 rounded-[3px] text-md flex items-center font-medium transition-colors cursor-pointer ${
              activeMenu() === 'edit'
                ? 'bg-[var(--bg-surface-active)] text-white font-semibold'
                : 'text-[var(--text-main)] hover:bg-white/10'
            }`}
            onClick={() => setActiveMenu(activeMenu() === 'edit' ? null : 'edit')}
            onMouseEnter={() => handleMenuHover('edit')}
          >
            Edit
          </button>
          <Show when={activeMenu() === 'edit'}>
            <div
              id="menu-dropdown-edit"
              class="absolute left-0 top-full mt-1 w-72 bg-[var(--bg-panel)] border border-[var(--border-color)] rounded-[3px] shadow-2xl py-1 z-50 text-md flex flex-col font-sans"
            >
              <button
                id="menu-item-select-all"
                type="button"
                disabled={!props.hasFolder}
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-colors"
                onClick={() => runAction(props.onSelectAll)}
              >
                <span>Select All Filtered</span>
                <span class="text-md font-mono opacity-60">Ctrl+A</span>
              </button>

              <button
                id="menu-item-clear-selection"
                type="button"
                disabled={!props.hasSelection}
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left disabled:opacity-40 disabled:pointer-events-none cursor-pointer transition-colors"
                onClick={() => runAction(props.onClearSelection)}
              >
                <span>Clear Selection</span>
                <span class="text-md font-mono opacity-60">Esc</span>
              </button>

              <div class="h-px bg-[var(--border-color)] my-1" />

              <button
                id="menu-item-reset-filters"
                type="button"
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left cursor-pointer transition-colors"
                onClick={() => runAction(props.onClearFilters)}
              >
                <div class="flex items-center gap-2">
                  <FilterX size={13} />
                  <span>Reset All Filters</span>
                </div>
              </button>
            </div>
          </Show>
        </div>

        {/* HELP MENU */}
        <div id="menu-help-container" class="relative">
          <button
            id="menu-trigger-help"
            type="button"
            class={`h-7 min-h-[28px] px-2.5 rounded-[3px] text-md flex items-center font-medium transition-colors cursor-pointer ${
              activeMenu() === 'help'
                ? 'bg-[var(--bg-surface-active)] text-white font-semibold'
                : 'text-[var(--text-main)] hover:bg-white/10'
            }`}
            onClick={() => setActiveMenu(activeMenu() === 'help' ? null : 'help')}
            onMouseEnter={() => handleMenuHover('help')}
          >
            Help
          </button>
          <Show when={activeMenu() === 'help'}>
            <div
              id="menu-dropdown-help"
              class="absolute left-0 top-full mt-1 w-64 bg-[var(--bg-panel)] border border-[var(--border-color)] rounded-[3px] shadow-2xl py-1 z-50 text-md flex flex-col font-sans"
            >
              <button
                id="menu-item-help-guide"
                type="button"
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left cursor-pointer transition-colors"
                onClick={() => runAction(props.onOpenHelp)}
              >
                <div class="flex items-center gap-2">
                  <HelpCircle size={13} />
                  <span>Quick Guide & Hotkeys</span>
                </div>
                <span class="text-md font-mono opacity-60">?</span>
              </button>

              <button
                id="menu-item-help-settings"
                type="button"
                class="px-3 py-1.5 flex items-center justify-between hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)] text-[var(--text-main)] text-left cursor-pointer transition-colors"
                onClick={() => runAction(props.onOpenSettings)}
              >
                <div class="flex items-center gap-2">
                  <Settings size={13} />
                  <span>Settings…</span>
                </div>
              </button>
            </div>
          </Show>
        </div>
      </div>

      {/* Vertical Divider */}
      <div class="h-4 w-px bg-[var(--border-color)] mx-1 shrink-0" />

      <nav
        aria-label="Search sources"
        class="flex items-center gap-1 shrink-0"
        onClick={() => setActiveMenu(null)}
        onFocusIn={() => setActiveMenu(null)}
      >
        {props.navigation}
      </nav>

      <Show when={props.libraryVisible} fallback={<div class="flex-1 min-w-0" />}>
        <div class="h-4 w-px bg-[var(--border-color)] mx-1 shrink-0" />

        {/* Main Integrated Workspace Controls */}
        <div
          id="menubar-controls-group"
          class="flex items-center gap-2 flex-1 min-w-20 overflow-x-auto whitespace-nowrap [&>*]:shrink-0"
        >
          <Show when={props.hasFolder}>
            {/* Channels Filter Segmented Control */}
            <SegmentedControl
              id="menubar-channels-control"
              value={props.channels}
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
              disabled={!props.hasActiveFilters}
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
      </Show>

      {/* Active Document / Library Breadcrumb */}
      <Show when={props.libraryVisible && props.hasFolder && props.folderName}>
        <div
          id="menubar-library-breadcrumb"
          class="pl-3 border-l border-[var(--border-color)] flex items-center gap-1.5 text-md font-mono text-[var(--text-muted)] min-w-0 max-w-xs"
          title={props.folderName}
        >
          <Folder size={13} class="text-[var(--accent-color)] shrink-0" />
          <span class="truncate">{props.folderName}</span>
        </div>
      </Show>
    </nav>
  )
}
