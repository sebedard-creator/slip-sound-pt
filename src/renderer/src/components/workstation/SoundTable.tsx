import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { SoundRow, SortColumn, SortDir } from '../../../../preload/index'
import { IconButton } from '../ui/IconButton'
import { XIcon, FileAudioIcon, RefreshCwIcon, SearchIcon } from '../icons'

export interface SoundTableProps {
  results: SoundRow[]
  resultOffset: number
  spottedPaths: ReadonlySet<string>
  sourceOnline: boolean
  selected: number
  multiSelected: Map<string, SoundRow>
  multiSelectTotalSize: number
  sortBy?: SortColumn
  sortDir: SortDir
  loadingMore: boolean
  matchingCount: number
  hasMore: boolean
  countPending: boolean
  listContainerRef?: (el: HTMLDivElement) => void
  onListScroll?: (e: Event) => void
  onToggleSort: (column: SortColumn) => void
  onRowClick: (index: number, e: MouseEvent) => void
  onRowDblClick: (index: number, e: MouseEvent) => void
  onRowContextMenu: (index: number, e: MouseEvent) => void
  emptyMessage?: string
  onClearMultiSelection: () => void
  formatDuration: (s?: number | null) => string
  formatSize: (bytes?: number | null) => string
}

export const SOUND_TABLE_COLUMNS = [
  { id: 'channels', label: 'Channel' },
  { id: 'description', label: 'Description' },
  { id: 'category', label: 'Category' },
  { id: 'library', label: 'Library' },
  { id: 'duration', label: 'Duration' },
  { id: 'popularity', label: 'Popularity' },
  { id: 'source', label: 'Source' },
  { id: 'filename', label: 'Filename' }
] as const

export const SOUND_ROW_HEIGHT = 20
const DEFAULT_GRID =
  '100px minmax(260px,2fr) minmax(160px,1.2fr) minmax(180px,1fr) 105px 120px minmax(160px,1fr) minmax(220px,2fr)'
const COLUMN_WIDTHS_KEY = 'slipsound:table-column-widths'
const MIN_COLUMN_WIDTH = 48
const MAX_COLUMN_WIDTH = 1_000_000
const isNarrowNumeric = (id: SortColumn) => id === 'channels' || id === 'popularity'
const minimumWidth = (id: SortColumn) => (isNarrowNumeric(id) ? 20 : MIN_COLUMN_WIDTH)
const fullHeaderWidth = (id: SortColumn) =>
  id === 'channels' ? 96 : id === 'popularity' ? 112 : MIN_COLUMN_WIDTH

function loadColumnWidths(): number[] | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLUMN_WIDTHS_KEY) ?? 'null')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null
    const widths = SOUND_TABLE_COLUMNS.map(
      (column) =>
        (saved as Record<string, unknown>)[column.id] ??
        (column.id === 'popularity' ? 120 : undefined)
    )
    if (
      widths.every(
        (width, index): width is number =>
          typeof width === 'number' &&
          Number.isFinite(width) &&
          width >= minimumWidth(SOUND_TABLE_COLUMNS[index].id) &&
          width <= MAX_COLUMN_WIDTH
      )
    )
      return widths
  } catch {
    // Invalid or unavailable local storage falls back to the responsive layout.
  }
  return null
}

export function SoundTable(props: SoundTableProps) {
  const [columnWidths, setColumnWidths] = createSignal<number[] | null>(loadColumnWidths())
  const [renderedWidths, setRenderedWidths] = createSignal<number[]>([])
  const [frameWidth, setFrameWidth] = createSignal(116)
  let headerScroll: HTMLDivElement | undefined
  let header: HTMLDivElement | undefined
  let body: HTMLDivElement | undefined
  const headerCells: HTMLDivElement[] = []
  const [scrollTop, setScrollTop] = createSignal(0)
  const [viewportHeight, setViewportHeight] = createSignal(300)
  const visibleRange = createMemo(() => ({
    start: Math.max(
      0,
      Math.min(props.results.length, Math.floor(scrollTop() / SOUND_ROW_HEIGHT)) - 10
    ),
    end: Math.min(
      props.results.length,
      Math.ceil((scrollTop() + viewportHeight()) / SOUND_ROW_HEIGHT) + 10
    )
  }))
  const visibleRows = () => props.results.slice(visibleRange().start, visibleRange().end)
  const rowIndex = (index: number) => visibleRange().start + index
  createEffect(() => {
    props.results.length
    viewportHeight()
    const maximum = Math.max(0, body ? body.scrollHeight - body.clientHeight : 0)
    if (scrollTop() > maximum) {
      setScrollTop(maximum)
      if (body) body.scrollTop = maximum
    }
  })

  let drag:
    | {
        index: number
        pointerId: number
        startX: number
        widths: number[]
        previous: number[] | null
        handle: HTMLDivElement
        cursor: string
        userSelect: string
      }
    | undefined

  const grid = () =>
    columnWidths()
      ?.map((width) => `${width}px`)
      .join(' ') ?? DEFAULT_GRID
  const tableWidth = () => {
    const widths = columnWidths()
    return widths
      ? `${Math.ceil(widths.reduce((sum, width) => sum + width, 0) + frameWidth())}px`
      : '1428px'
  }

  function updateMeasurements(): void {
    if (!header?.isConnected || !header.clientWidth) return
    setRenderedWidths(headerCells.map((cell) => cell.getBoundingClientRect().width))
    const style = getComputedStyle(header)
    setFrameWidth(
      parseFloat(style.paddingLeft) +
        parseFloat(style.paddingRight) +
        parseFloat(style.columnGap) * (SOUND_TABLE_COLUMNS.length - 1)
    )
  }

  function currentWidths(): number[] {
    return columnWidths() ?? headerCells.map((cell) => cell.getBoundingClientRect().width)
  }

  function compactHeader(index: number): boolean {
    const column = SOUND_TABLE_COLUMNS[index]
    const width = columnWidths()?.[index] ?? renderedWidths()[index]
    return isNarrowNumeric(column.id) && width !== undefined && width < fullHeaderWidth(column.id)
  }

  function saveWidths(): void {
    const widths = columnWidths()
    if (!widths) return
    try {
      localStorage.setItem(
        COLUMN_WIDTHS_KEY,
        JSON.stringify(
          Object.fromEntries(SOUND_TABLE_COLUMNS.map((column, index) => [column.id, widths[index]]))
        )
      )
    } catch {
      // Resizing still works when local preferences cannot be saved.
    }
  }

  function setColumnWidth(index: number, width: number, widths = currentWidths()): void {
    setColumnWidths(
      widths.map((previous, position) =>
        position === index
          ? Math.min(
              MAX_COLUMN_WIDTH,
              Math.max(minimumWidth(SOUND_TABLE_COLUMNS[index].id), Math.ceil(width))
            )
          : previous
      )
    )
  }

  function startResize(index: number, event: PointerEvent): void {
    if (event.button !== 0 || drag) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget as HTMLDivElement
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    updateMeasurements()
    drag = {
      index,
      pointerId: event.pointerId,
      startX: event.clientX,
      widths: currentWidths(),
      previous: columnWidths(),
      handle,
      cursor: document.body.style.cursor,
      userSelect: document.body.style.userSelect
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  function moveResize(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.pointerId) return
    setColumnWidth(drag.index, drag.widths[drag.index] + event.clientX - drag.startX, drag.widths)
  }

  function finishResize(cancel = false, pointerId?: number): void {
    if (!drag || (pointerId !== undefined && pointerId !== drag.pointerId)) return
    const previous = drag
    drag = undefined
    if (cancel) setColumnWidths(previous.previous)
    else saveWidths()
    document.body.style.cursor = previous.cursor
    document.body.style.userSelect = previous.userSelect
    if (previous.handle.hasPointerCapture(previous.pointerId))
      previous.handle.releasePointerCapture(previous.pointerId)
  }

  function fitColumn(index: number): void {
    const button = headerCells[index]?.querySelector('button')
    if (!button || !body) return
    updateMeasurements()
    const widths = currentWidths()
    const measurement = document.createElement('div')
    measurement.style.cssText =
      'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;width:max-content;contain:layout style'
    const clone = button.cloneNode(true) as HTMLElement
    const headerStyle = getComputedStyle(button)
    clone.style.font = headerStyle.font
    clone.style.letterSpacing = headerStyle.letterSpacing
    clone.style.width = 'max-content'
    clone.style.overflow = 'visible'
    const text = clone.querySelector<HTMLElement>('.truncate')
    if (text) {
      text.textContent = SOUND_TABLE_COLUMNS[index].label
      text.style.overflow = 'visible'
      text.style.width = 'max-content'
    }
    clone.style.paddingRight = '8px'
    measurement.append(clone)
    document.body.append(measurement)
    try {
      let width = Math.max(
        fullHeaderWidth(SOUND_TABLE_COLUMNS[index].id),
        clone.getBoundingClientRect().width + (compactHeader(index) ? 20 : 0)
      )
      const context = document.createElement('canvas').getContext('2d')
      if (context) {
        const bodyStyle = getComputedStyle(body)
        context.font = `500 ${bodyStyle.fontSize} ${bodyStyle.fontFamily}`
        const column = SOUND_TABLE_COLUMNS[index].id
        for (const row of props.results) {
          const value =
            column === 'channels'
              ? String(row.channels || '-')
              : column === 'description'
                ? row.metadata?.bwf?.description || '-'
                : column === 'category'
                  ? row.category && row.category !== 'Uncategorized'
                    ? row.category + (row.subcategory ? ' / ' + row.subcategory : '')
                    : '-'
                  : column === 'library'
                    ? row.metadata?.library || '-'
                    : column === 'duration'
                      ? props.formatDuration(row.duration)
                      : column === 'popularity'
                        ? String(row.popularity ?? 0)
                        : column === 'source'
                          ? row.metadata?.source || '-'
                          : row.filename + (row.missing ? ' Missing' : '')
          const measured = ['channels', 'duration', 'popularity'].includes(column)
            ? value.replace(/\d/g, '0')
            : value
          width = Math.max(
            width,
            context.measureText(measured).width +
              (column === 'filename' ? (row.missing ? 26 : 22) : 0)
          )
        }
      }
      setColumnWidth(index, width + 2, widths)
      saveWidths()
    } finally {
      measurement.remove()
    }
  }

  function resizeKey(index: number, event: KeyboardEvent): void {
    if (event.key === 'Escape' && drag) {
      event.preventDefault()
      event.stopPropagation()
      finishResize(true)
      return
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'Enter'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Enter') fitColumn(index)
    else {
      const step = event.shiftKey ? 32 : 8
      const width = currentWidths()[index] + (event.key === 'ArrowLeft' ? -step : step)
      setColumnWidth(
        index,
        event.key === 'Home' ? minimumWidth(SOUND_TABLE_COLUMNS[index].id) : width
      )
      saveWidths()
    }
  }

  onMount(() => {
    updateMeasurements()
    const measure = () => {
      updateMeasurements()
      if (body) setViewportHeight(body.clientHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (header) observer.observe(header)
    if (body) observer.observe(body)
    const blur = () => finishResize()
    window.addEventListener('blur', blur)
    onCleanup(() => {
      finishResize()
      observer.disconnect()
      window.removeEventListener('blur', blur)
    })
  })

  return (
    <div
      id="sound-table-container"
      class="flex-1 flex flex-col min-w-0 bg-[var(--bg-main)] overflow-hidden relative"
      style={{ '--sound-table-columns': grid() }}
    >
      {/* Multi-Select Floating Notification */}
      <Show when={props.multiSelected.size > 0}>
        <div
          id="sound-table-multiselect-bar"
          class="flex items-center justify-between px-3 py-1.5 bg-[var(--bg-surface-active)] text-white text-md font-medium border-b border-[var(--bg-surface-active)] shadow-xs select-none shrink-0"
        >
          <div class="flex items-center gap-2">
            <span>
              {props.multiSelected.size} sounds selected (
              {props.formatSize(props.multiSelectTotalSize)})
            </span>
          </div>
          <div class="flex items-center gap-2">
            <IconButton
              id="multiselect-btn-close"
              size="xs"
              tooltip="Clear selection"
              onClick={props.onClearMultiSelection}
            >
              <XIcon size={12} />
            </IconButton>
          </div>
        </div>
      </Show>

      <div
        id="sound-table-header-scroll"
        ref={headerScroll}
        class="shrink-0 overflow-x-hidden overflow-y-scroll bg-[var(--bg-panel-header)]"
        onScroll={(event) => {
          if (body && body.scrollLeft !== event.currentTarget.scrollLeft)
            body.scrollLeft = event.currentTarget.scrollLeft
        }}
      >
        {/* Sound Results Table Header */}
        <div
          id="sound-table-header"
          ref={header}
          class="grid grid-cols-[var(--sound-table-columns)] gap-3 px-4 h-8 min-h-[32px] items-center bg-[var(--bg-panel-header)] border-b border-[var(--border-color)] text-md font-semibold tracking-wider text-[var(--text-muted)] select-none w-full"
          style={{ 'min-width': tableWidth() }}
        >
          <For each={SOUND_TABLE_COLUMNS}>
            {(column, index) => (
              <div
                class="relative min-w-0 h-full"
                ref={(element) => {
                  headerCells[index()] = element
                }}
              >
                <button
                  id={`th-${column.id}`}
                  type="button"
                  class="relative flex items-center cursor-pointer w-full h-full transition-colors group select-none text-left"
                  aria-label={column.label}
                  aria-pressed={props.sortBy === column.id}
                  aria-description={
                    props.sortBy === column.id
                      ? `Sorted ${props.sortDir === 'asc' ? 'ascending' : 'descending'}`
                      : undefined
                  }
                  style={{
                    'padding-right':
                      props.sortBy === column.id ? '9px' : compactHeader(index()) ? '0' : '8px',
                    'text-overflow': isNarrowNumeric(column.id) ? 'clip' : undefined
                  }}
                  classList={{
                    'text-[var(--accent-color)] font-semibold': props.sortBy === column.id,
                    'hover:text-[var(--text-main)]': props.sortBy !== column.id,
                    'justify-center': column.id === 'channels' || compactHeader(index()),
                    'justify-end':
                      column.id === 'duration' ||
                      (column.id === 'popularity' && !compactHeader(index()))
                  }}
                  onClick={() => props.onToggleSort(column.id)}
                  title={`Sort by ${column.label}`}
                >
                  <span
                    class="min-w-0 truncate"
                    style={{ 'text-overflow': isNarrowNumeric(column.id) ? 'clip' : undefined }}
                  >
                    {compactHeader(index()) ? (column.id === 'channels' ? 'C' : 'P') : column.label}
                  </span>
                  <Show when={props.sortBy === column.id}>
                    <svg
                      data-sort-direction={props.sortDir}
                      aria-hidden="true"
                      width="7"
                      height="5"
                      viewBox="0 0 8 5"
                      class="absolute right-0 top-1/2 -translate-y-1/2 text-[var(--text-main)] pointer-events-none"
                    >
                      <path
                        d={props.sortDir === 'asc' ? 'M0 5L4 0L8 5Z' : 'M0 0L4 5L8 0Z'}
                        fill="currentColor"
                      />
                    </svg>
                  </Show>
                </button>
                <div
                  id={`resize-${column.id}`}
                  role="separator"
                  tabIndex={0}
                  aria-orientation="vertical"
                  aria-label={`Resize ${column.label} column`}
                  aria-controls="sound-table-body"
                  aria-valuemin={minimumWidth(column.id)}
                  aria-valuemax={MAX_COLUMN_WIDTH}
                  aria-valuenow={Math.round(
                    columnWidths()?.[index()] ??
                      renderedWidths()[index()] ??
                      minimumWidth(column.id)
                  )}
                  class="absolute top-0 -right-2.5 w-2 h-full cursor-col-resize touch-none flex items-center justify-center hover:bg-[var(--accent-subtle)] focus-visible:outline focus-visible:outline-[var(--accent-color)]"
                  title="Drag to resize. Double-click to fit displayed results. Arrow keys resize; Enter fits."
                  onPointerDown={(event) => startResize(index(), event)}
                  onPointerMove={moveResize}
                  onPointerUp={(event) => finishResize(false, event.pointerId)}
                  onPointerCancel={(event) => finishResize(true, event.pointerId)}
                  onLostPointerCapture={(event) => finishResize(false, event.pointerId)}
                  onKeyDown={(event) => resizeKey(index(), event)}
                  onClick={(event) => event.stopPropagation()}
                  onDblClick={(event) => {
                    event.stopPropagation()
                    fitColumn(index())
                  }}
                >
                  <span class="w-px h-5 bg-[var(--border-color)] pointer-events-none" />
                </div>
              </div>
            )}
          </For>
        </div>
      </div>

      {/* Sound Results Rows with Infinite Scroll */}
      <div
        id="sound-table-body"
        ref={(element) => {
          body = element
          props.listContainerRef?.(element)
        }}
        class="flex-1 overflow-x-auto overflow-y-scroll min-h-0 dcc-scroll select-none font-sans text-[15px] leading-[18px] bg-[var(--bg-main)]"
        onScroll={(event) => {
          if (headerScroll && headerScroll.scrollLeft !== event.currentTarget.scrollLeft)
            headerScroll.scrollLeft = event.currentTarget.scrollLeft
          setScrollTop(event.currentTarget.scrollTop)
          props.onListScroll?.(event)
        }}
      >
        <div class="relative min-h-full w-full" style={{ 'min-width': tableWidth() }}>
          <div
            aria-hidden="true"
            style={{ height: `${visibleRange().start * SOUND_ROW_HEIGHT}px` }}
          />
          <For
            each={visibleRows()}
            fallback={
              <div
                id="sound-table-empty-state"
                class="flex flex-col items-center justify-center p-12 text-[var(--text-muted)] gap-2"
              >
                <SearchIcon size={24} class="opacity-30" />
                <span class="text-md">
                  {props.emptyMessage ?? 'No sounds match the current filter'}
                </span>
              </div>
            }
          >
            {(row, i) => (
              <div
                id={`sound-row-${rowIndex(i())}`}
                class="grid grid-cols-[var(--sound-table-columns)] gap-3 px-4 items-center border-b border-transparent cursor-pointer text-[var(--text-main)] transition-colors group hover:bg-[var(--bg-surface-hover)]"
                style={{ height: `${SOUND_ROW_HEIGHT}px`, 'min-height': `${SOUND_ROW_HEIGHT}px` }}
                classList={{
                  'bg-[var(--bg-panel)]': rowIndex(i()) % 2 === 1,
                  'bg-[var(--bg-main)]': rowIndex(i()) % 2 === 0,
                  'bg-[var(--accent-color)]/25! hover:bg-[var(--accent-color)]/30! text-[var(--text-main)] shadow-[inset_3px_0_var(--accent-color)] font-medium':
                    rowIndex(i()) === props.selected,
                  'bg-[var(--accent-color)]/15! shadow-[inset_2px_0_var(--accent-color)]':
                    props.multiSelected.has(row.path) && rowIndex(i()) !== props.selected
                }}
                data-idx={rowIndex(i())}
                data-spotted={props.spottedPaths.has(row.path) ? 'true' : undefined}
                draggable={false}
                onClick={(e) => props.onRowClick(rowIndex(i()), e)}
                onDblClick={(e) => props.onRowDblClick(rowIndex(i()), e)}
                onDragStart={(e) => e.preventDefault()}
                onContextMenu={(e) => props.onRowContextMenu(rowIndex(i()), e)}
                title={row.path + (props.spottedPaths.has(row.path) ? '\nSpotted in Pro Tools during this app session' : '')}
              >
                <div
                  class="text-center text-[var(--text-main)] tabular-nums truncate group-hover:text-[var(--text-main)]"
                  style={{ 'text-overflow': 'clip' }}
                  title={String(row.channels || '-')}
                >
                  {row.channels || '-'}
                </div>

                <div
                  class="truncate text-[var(--text-main)] group-hover:text-[var(--text-main)]"
                  title={row.metadata?.bwf?.description || undefined}
                >
                  {row.metadata?.bwf?.description || '-'}
                </div>

                <div class="truncate text-[var(--text-main)]">
                  <Show
                    when={row.category && row.category !== 'Uncategorized'}
                    fallback={<span class="text-[var(--text-main)]">-</span>}
                  >
                    <span
                      class="truncate"
                      title={`${row.category}${row.subcategory ? ' > ' + row.subcategory : ''}${row.category_manual ? ' (manually set)' : ' (file metadata)'}`}
                    >
                      {row.subcategory ? `${row.category} / ${row.subcategory}` : row.category}
                    </span>
                  </Show>
                </div>

                <div
                  class="truncate text-[var(--text-main)] group-hover:text-[var(--text-main)]"
                  title={row.metadata?.library || undefined}
                >
                  {row.metadata?.library || '-'}
                </div>

                <div class="text-right text-[var(--text-main)] tabular-nums truncate group-hover:text-[var(--text-main)]">
                  {props.formatDuration(row.duration)}
                </div>

                <div
                  class="text-right text-[var(--text-main)] tabular-nums truncate"
                  style={{ 'text-overflow': 'clip' }}
                  title={`${row.popularity ?? 0} confirmed Pro Tools Spot transfers`}
                >
                  {row.popularity ?? 0}
                </div>

                <div
                  class="truncate text-[var(--text-main)] group-hover:text-[var(--text-main)]"
                  title={row.metadata?.source || undefined}
                >
                  {row.metadata?.source || '-'}
                </div>

                <div class="flex items-center gap-2 truncate">
                  <FileAudioIcon size={14} class="shrink-0 text-[var(--accent-color)]" />
                  <span class="truncate font-medium text-[var(--text-main)]">{row.filename}</span>
                  <Show when={row.missing}>
                    <span title="File not seen in the last complete scan">Missing</span>
                  </Show>
                </div>
              </div>
            )}
          </For>

          <div
            aria-hidden="true"
            style={{
              height: `${Math.max(0, props.results.length - visibleRange().end) * SOUND_ROW_HEIGHT}px`
            }}
          />

          {/* Infinite Scroll Footer */}
          <Show when={props.results.length > 0}>
            <div
              id="sound-table-footer"
              class="py-3 px-4 flex items-center justify-center text-md text-[var(--text-muted)] border-t border-[var(--border-color)]"
            >
              <Show when={props.loadingMore}>
                <div id="sound-table-loading-more" class="flex items-center gap-2">
                  <RefreshCwIcon size={14} class="animate-spin text-[var(--accent-color)]" />
                  <span>Loading more sounds…</span>
                </div>
              </Show>
              <Show when={!props.loadingMore && !props.hasMore && props.results.length > 50}>
                <span
                  id="sound-table-all-loaded"
                  class="font-mono text-md text-[var(--text-muted)]"
                >
                  {props.resultOffset > 0
                    ? `Results ${props.resultOffset + 1}–${props.resultOffset + props.results.length} of ${props.matchingCount}`
                    : `All ${props.results.length} sounds loaded`}
                </span>
              </Show>
            </div>
          </Show>

          <Show when={props.results.length > 0}>
            <div
              id="sound-table-column-grid"
              aria-hidden="true"
              tabIndex={-1}
              class="pointer-events-none absolute inset-0"
            >
              <div class="grid grid-cols-[var(--sound-table-columns)] gap-3 px-4 h-full">
                <For each={SOUND_TABLE_COLUMNS}>{() => <span />}</For>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
