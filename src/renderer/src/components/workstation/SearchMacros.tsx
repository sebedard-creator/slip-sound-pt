import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { ArrowDownToLine, ArrowLeft, ArrowRight, Check, ClipboardPaste, Pencil, Plus } from 'lucide-solid'
import { Button } from '../ui/Button'
import { ContextMenu, type MenuItem } from '../ui/ContextMenu'
import { showToast } from '../ui/Toast'
import { canSearchLibrary, librarySearchError } from '../../librarySearch'
import { MACRO_COLORS, MACRO_SHORTCUTS, getMacroColor, readSearchMacros, validateSearchMacro, writeSearchMacros,
  type MacroColor, type MacroShortcut, type SearchMacro } from '../../searchMacros'
import { formatRegionTime, parseRegionClipboard, parseRegionTimes } from '../../../../shared/regionTime'
import { clipGainLabel, MAX_CLIP_GAIN_DB, MIN_CLIP_GAIN_DB, validateClipGainDb } from '../../../../shared/clipGain'

function MacroEditor(props: {
  macro: SearchMacro
  existing: boolean
  macros: readonly SearchMacro[]
  storageError: string
  onSave: (macro: SearchMacro) => void
  onDelete: () => void
  onClose: () => void
}): JSX.Element {
  let dialog: HTMLDialogElement | undefined
  let nameInput: HTMLInputElement | undefined
  const [name, setName] = createSignal(props.macro.name)
  const [searchTerm, setSearchTerm] = createSignal(props.macro.searchTerm)
  const [clipGain, setClipGain] = createSignal(String(props.macro.clipGainDb ?? 0))
  const [color, setColor] = createSignal<MacroColor>(getMacroColor(props.macro.color).id)
  const [shortcut, setShortcut] = createSignal<MacroShortcut | ''>(props.macro.shortcut ?? '')
  const shortcutPrefix = window.electron?.process.platform === 'darwin' ? '⌘' : 'Ctrl+'
  const assignedMacro = (key: MacroShortcut): SearchMacro | undefined => props.macros.find(macro => macro.id !== props.macro.id && macro.shortcut === key)
  const [autoSpot, setAutoSpot] = createSignal(props.macro.autoSpotMostPopular === true)
  const [inTime, setInTime] = createSignal(props.macro.spotRegion ? formatRegionTime(props.macro.spotRegion.start) : '')
  const [outTime, setOutTime] = createSignal(props.macro.spotRegion ? formatRegionTime(props.macro.spotRegion.end) : '')
  const [error, setError] = createSignal('')
  const [clipboardError, setClipboardError] = createSignal('')
  const searchError = createMemo(() => searchTerm().trim() && !canSearchLibrary(searchTerm(), true)
    ? librarySearchError(searchTerm()) || 'Enter a search term containing a letter or number.' : '')
  const regionError = createMemo(() => {
    if (!autoSpot()) return ''
    try { parseRegionTimes(inTime(), outTime()); return '' }
    catch (cause) { return cause instanceof Error ? cause.message : 'Invalid source region.' }
  })
  const gainError = createMemo(() => {
    try {
      if (!clipGain().trim()) throw new Error('Enter a Clip Gain in dB.')
      validateClipGainDb(Number(clipGain()))
      return ''
    } catch (cause) { return cause instanceof Error ? cause.message : 'Invalid Clip Gain.' }
  })
  const canSave = (): boolean => !!name().trim() && !!searchTerm().trim() && !searchError() && !gainError() && !regionError() && !clipboardError() && !props.storageError

  onMount(() => {
    dialog?.showModal()
    nameInput?.focus()
  })
  onCleanup(() => dialog?.close())

  function save(event: SubmitEvent): void {
    event.preventDefault()
    if (!canSave()) return
    try {
      let spotRegion = props.macro.spotRegion
      try { spotRegion = parseRegionTimes(inTime(), outTime()) }
      catch (cause) { if (autoSpot()) throw cause }
      props.onSave(validateSearchMacro({ id: props.macro.id, name: name(), searchTerm: searchTerm(),
        clipGainDb: Number(clipGain()), color: color(), shortcut: shortcut() || undefined, autoSpotMostPopular: autoSpot(), spotRegion }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The macro could not be saved.') }
  }

  function remove(): void {
    if (!window.confirm(`Delete macro “${props.macro.name}”?\nThis removes the saved macro only. Audio files and library data are unchanged.`)) return
    try { props.onDelete() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The macro could not be deleted.') }
  }

  function pastePair(text: string): void {
    const region = parseRegionClipboard(text)
    batch(() => { setInTime(formatRegionTime(region.start)); setOutTime(formatRegionTime(region.end)); setError(''); setClipboardError('') })
  }

  function pasteFromClipboard(): void {
    try { pastePair(window.api.readClipboardText()) }
    catch (cause) { setClipboardError(cause instanceof Error ? cause.message : 'The clipboard could not be read.') }
  }

  function onPaste(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text/plain') ?? ''
    try {
      pastePair(text)
      event.preventDefault()
    } catch (cause) {
      // Single timestamps keep the browser's normal paste behavior. A malformed
      // pair must not replace one field with both values or overwrite a valid draft.
      if (/[\s–—→-]/.test(text.trim())) {
        event.preventDefault()
        setClipboardError(cause instanceof Error ? cause.message : 'Invalid In/Out clipboard data.')
      }
    }
  }

  const inputClass = 'w-full rounded-[3px] border border-[var(--border-color)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-main)] select-text focus:outline-none focus:border-[var(--accent-color)]'
  return (
    <dialog id="search-macro-editor" ref={dialog} aria-labelledby="search-macro-editor-title"
      class="m-auto w-[480px] max-w-[96vw] max-h-[92vh] overflow-y-auto rounded-[var(--ui-radius)] border border-[var(--border-color)] bg-[var(--bg-panel)] p-0 text-[var(--text-main)] shadow-2xl backdrop:bg-black/75"
      onCancel={event => { event.preventDefault(); props.onClose() }}
      onKeyDown={event => event.stopPropagation()}>
      <form onSubmit={save} class="flex flex-col" style={{ 'max-height': 'calc(92vh - 2px)' }}>
        <header class="shrink-0 border-b border-[var(--border-color)] bg-[var(--bg-panel-header)] px-4 py-3">
          <h2 id="search-macro-editor-title" class="font-semibold">{props.existing ? 'Edit Macro' : 'New Macro'}</h2>
        </header>
        <div class="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
          <label class="flex flex-col gap-1">
            <span>Name</span>
            <input id="search-macro-name" ref={nameInput} class={inputClass} required maxLength={80}
              value={name()} placeholder="e.g. Room tones"
              onInput={event => { setName(event.currentTarget.value); setError('') }} />
          </label>
          <label class="flex flex-col gap-1">
            <span>Shortcut</span>
            <select id="search-macro-shortcut" class={inputClass} value={shortcut()}
              aria-describedby="search-macro-shortcut-help"
              onChange={event => { setShortcut(event.currentTarget.value as MacroShortcut | ''); setError('') }}>
              <option value="">None</option>
              <For each={MACRO_SHORTCUTS}>{key => <option value={key} disabled={!!assignedMacro(key)}>
                {shortcutPrefix}{key}{assignedMacro(key) ? ` — ${assignedMacro(key)!.name}` : ''}
              </option>}</For>
            </select>
            <span id="search-macro-shortcut-help" class="text-sm text-[var(--text-muted)]">
              Runs this macro in Local. Each shortcut can be assigned to one macro.
            </span>
          </label>
          <label class="flex flex-col gap-1">
            <span>Search Term</span>
            <textarea id="search-macro-term" class={`${inputClass} resize-y`} rows={4} required maxLength={4096}
              value={searchTerm()} placeholder={'e.g. (roomtone, "room tone") -traffic'}
              onInput={event => { setSearchTerm(event.currentTarget.value); setError('') }} />
          </label>
          <label class="flex flex-col gap-1">
            <span>Clip Gain (dB)</span>
            <input id="search-macro-clip-gain" type="number" class={`${inputClass} tabular-nums`}
              required min={MIN_CLIP_GAIN_DB} max={MAX_CLIP_GAIN_DB} step="0.1" value={clipGain()}
              aria-describedby="search-macro-clip-gain-help"
              onInput={event => { setClipGain(event.currentTarget.value); setError('') }} />
            <span id="search-macro-clip-gain-help" class="text-sm text-[var(--text-muted)]">
              Rendered into automatic and manual Pro Tools sends after this macro. 0 dB is unity.
              Positive gain can clip. A manually entered search resets the gain.
            </span>
          </label>
          <fieldset id="search-macro-colors" class="min-w-0">
            <legend class="mb-2">Color <span class="text-sm text-[var(--text-muted)]">· {getMacroColor(color()).label}</span></legend>
            <div class="flex flex-wrap gap-2">
              <For each={MACRO_COLORS}>{preset => (
                <label class="macro-color-option" title={preset.label}
                  style={{ '--macro-bg': preset.background, '--macro-fg': preset.foreground }}>
                  <input id={`search-macro-color-${preset.id}`} type="radio" name="search-macro-color"
                    value={preset.id} checked={color() === preset.id} aria-label={preset.label} class="sr-only"
                    onChange={() => { setColor(preset.id); setError('') }} />
                  <span class="macro-color-swatch" aria-hidden="true">
                    <Show when={color() === preset.id}><Check size={16} /></Show>
                  </span>
                </label>
              )}</For>
            </div>
          </fieldset>
          <label class="flex items-start gap-2 cursor-pointer">
            <input id="search-macro-auto-spot" type="checkbox" checked={autoSpot()}
              class="mt-1 shrink-0 accent-[var(--accent-color)]"
              onChange={event => { setAutoSpot(event.currentTarget.checked); setError(''); setClipboardError('') }} />
            <span>Automatically Spot Most Popular Result</span>
          </label>
          <Show when={autoSpot()}>
            <fieldset id="search-macro-region" class="flex min-w-0 flex-col gap-2">
              <legend class="mb-2">Source Region</legend>
              <Button id="search-macro-paste-region" type="button" size="xs" class="self-start"
                icon={<ClipboardPaste size={12} aria-hidden="true" />} onClick={pasteFromClipboard}>
                Paste In/Out
              </Button>
              <div class="grid grid-cols-2 gap-3">
                <label class="flex min-w-0 flex-col gap-1">
                  <span>In (mm:ss:ms)</span>
                  <input id="search-macro-region-in" class={`${inputClass} font-mono tabular-nums`}
                    value={inTime()} placeholder="00:00:000" maxLength={16} onPaste={onPaste}
                    onInput={event => { setInTime(event.currentTarget.value); setError(''); setClipboardError('') }} />
                </label>
                <label class="flex min-w-0 flex-col gap-1">
                  <span>Out (mm:ss:ms)</span>
                  <input id="search-macro-region-out" class={`${inputClass} font-mono tabular-nums`}
                    value={outTime()} placeholder="mm:ss:ms" maxLength={16} onPaste={onPaste}
                    onInput={event => { setOutTime(event.currentTarget.value); setError(''); setClipboardError('') }} />
                </label>
              </div>
              <p class="text-sm text-[var(--text-muted)]">
                Times are measured from the start of the sound file, not the Pro Tools timeline.
                Leave both empty for the whole sound. Out must be after In and fit the chosen sound.
              </p>
            </fieldset>
            <p class="text-sm text-[var(--text-muted)]">
              Sorts matching sounds by Popularity and sends the saved region, or the whole sound, through Prepare &amp; Spot.
              Uses the current Sum to Mono and Export as Region settings. Equal counts use filename order.
            </p>
          </Show>
          <p class="text-sm text-[var(--text-muted)]">
            Clicking the macro replaces the current search and runs it immediately. Boolean search syntax is supported.
          </p>
          <Show when={props.storageError || error() || clipboardError() || searchError() || gainError() || regionError()}>
            <p role="alert" class="text-sm text-red-300 whitespace-pre-wrap">{props.storageError || error() || clipboardError() || searchError() || gainError() || regionError()}</p>
          </Show>
        </div>
        <footer class="flex shrink-0 items-center gap-2 border-t border-[var(--border-color)] bg-[var(--bg-panel-header)] px-4 py-3">
          <div class="mr-auto">
            <Show when={props.existing}>
              <Button id="search-macro-delete" type="button" class="text-red-300!" onClick={remove}>Delete</Button>
            </Show>
          </div>
          <Button id="search-macro-cancel" type="button" onClick={props.onClose}>Cancel</Button>
          <Button id="search-macro-save" type="submit" variant="primary" disabled={!canSave()}>Save</Button>
        </footer>
      </form>
    </dialog>
  )
}

export function SearchMacros(props: {
  currentSearch: string
  disabled?: boolean
  shortcutsDisabled?: boolean
  onRun: (macro: SearchMacro) => void
  onInteractionChange: (open: boolean) => void
}): JSX.Element {
  let initial: SearchMacro[] = []
  let storageError = ''
  try { initial = readSearchMacros() }
  catch { storageError = 'Saved macros could not be loaded. Saving is disabled to protect existing data. Restart after restoring access to local preferences.' }
  const [macros, setMacros] = createSignal(initial)
  const [editor, setEditor] = createSignal<SearchMacro>()
  const [menu, setMenu] = createSignal<{ id: string; x: number; y: number }>()
  const [draggedId, setDraggedId] = createSignal<string>()
  const [dropTarget, setDropTarget] = createSignal<{ id: string; after: boolean }>()
  const [orderNotice, setOrderNotice] = createSignal('')
  const dragType = 'application/x-slip-sound-macro'
  let strip: HTMLDivElement | undefined
  let suppressClickUntil = 0
  const isMac = window.electron?.process.platform === 'darwin'
  const shortcutPrefix = isMac ? '⌘' : 'Ctrl+'
  createEffect(() => props.onInteractionChange(!!editor() || !!menu() || !!draggedId()))
  onCleanup(() => props.onInteractionChange(false))
  function onShortcut(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey ||
      (isMac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
      props.disabled || props.shortcutsDisabled || editor() || menu() || draggedId()) return
    const key = /^[0-9]$/.test(event.key) ? event.key : /^Digit([0-9])$/.exec(event.code)?.[1]
    const macro = macros().find(value => value.shortcut !== undefined && value.shortcut === key)
    if (!macro || document.querySelector('dialog[open], [role="menu"], #menu-dropdown-file')) return
    event.preventDefault()
    event.stopPropagation()
    props.onRun(macro)
  }
  onMount(() => {
    window.addEventListener('keydown', onShortcut, true)
    onCleanup(() => window.removeEventListener('keydown', onShortcut, true))
  })

  function openNew(): void {
    if (props.disabled) return
    setEditor({ id: crypto.randomUUID(), name: '', searchTerm: props.currentSearch })
  }
  function edit(id: string): void {
    const macro = macros().find(value => value.id === id)
    if (macro && !props.disabled) {
      setEditor({ ...macro })
    }
  }
  function save(macro: SearchMacro): void {
    const next = macros().some(value => value.id === macro.id)
      ? macros().map(value => value.id === macro.id ? macro : value) : [...macros(), macro]
    writeSearchMacros(next)
    setMacros(next)
    setEditor(undefined)
  }
  function remove(id: string): void {
    const next = macros().filter(value => value.id !== id)
    writeSearchMacros(next)
    setMacros(next)
    setEditor(undefined)
  }
  function move(id: string, targetId: string, after: boolean): void {
    if (props.disabled || storageError || id === targetId) return
    const current = macros(), macro = current.find(value => value.id === id)
    const next = current.filter(value => value.id !== id)
    const targetIndex = next.findIndex(value => value.id === targetId)
    if (!macro || targetIndex < 0) return
    next.splice(targetIndex + Number(after), 0, macro)
    if (next.every((value, index) => value.id === current[index].id)) return
    try {
      // Publish the new order only after persistence succeeds; failed writes keep the old order.
      writeSearchMacros(next)
      setMacros(next)
      setOrderNotice(`Moved ${macro.name} ${after ? 'after' : 'before'} ${current.find(value => value.id === targetId)!.name}.`)
    } catch (cause) {
      showToast({ type: 'error', title: 'Macro order not saved',
        message: cause instanceof Error ? cause.message : 'The previous order has been kept.' })
    }
  }
  function endDrag(): void {
    suppressClickUntil = performance.now() + 300
    setDraggedId(undefined); setDropTarget(undefined)
  }
  function startDrag(id: string, event: DragEvent): void {
    if (props.disabled || storageError || editor() || menu() || !event.dataTransfer) { event.preventDefault(); return }
    event.dataTransfer.setData(dragType, id)
    event.dataTransfer.effectAllowed = 'move'
    setDraggedId(id); setDropTarget(undefined)
  }
  function targetAt(x: number): { id: string; after: boolean } | undefined {
    let last: string | undefined
    for (const button of strip?.querySelectorAll<HTMLButtonElement>('[data-macro-id]') ?? []) {
      const id = button.dataset.macroId!
      if (id === draggedId()) continue
      const bounds = button.getBoundingClientRect()
      if (x < bounds.left + bounds.width / 2) return { id, after: false }
      last = id
    }
    return last ? { id: last, after: true } : undefined
  }
  function dragOver(event: DragEvent): void {
    if (!draggedId() || props.disabled || !event.dataTransfer?.types.includes(dragType)) return
    event.preventDefault(); event.dataTransfer.dropEffect = 'move'
    if (strip) {
      const bounds = strip.getBoundingClientRect(), edge = Math.min(36, bounds.width / 4)
      if (event.clientX < bounds.left + edge) strip.scrollLeft -= 24
      else if (event.clientX > bounds.right - edge) strip.scrollLeft += 24
    }
    setDropTarget(targetAt(event.clientX))
  }
  function drop(event: DragEvent): void {
    const id = draggedId()
    if (!id) return
    event.preventDefault(); event.stopPropagation()
    try {
      const target = targetAt(event.clientX)
      if (event.dataTransfer?.getData(dragType) === id && target) move(id, target.id, target.after)
    } finally { endDrag() }
  }
  function menuItems(): MenuItem[] {
    // ContextMenu closes before invoking the action, so capture the selected ID.
    const id = menu()?.id
    const index = macros().findIndex(macro => macro.id === id)
    const left = macros()[index - 1], right = index >= 0 ? macros()[index + 1] : undefined
    return [
      { id: 'search-macro-menu-new', label: 'New Macro…', icon: Plus, disabled: props.disabled, onClick: openNew },
      { id: 'search-macro-menu-edit', label: 'Edit Macro…', icon: Pencil, disabled: props.disabled,
        onClick: () => { if (id) edit(id) } },
      { id: 'search-macro-menu-left', label: 'Move Left', icon: ArrowLeft, disabled: props.disabled || !!storageError || !left,
        onClick: () => { if (id && left) move(id, left.id, false) } },
      { id: 'search-macro-menu-right', label: 'Move Right', icon: ArrowRight, disabled: props.disabled || !!storageError || !right,
        onClick: () => { if (id && right) move(id, right.id, true) } }
    ]
  }

  return <>
    <div id="menubar-macros" ref={strip} role="group" aria-label="Search macros"
      onDragOver={dragOver} onDrop={drop}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(undefined)
      }}
      class="flex items-center gap-1 min-w-0 overflow-x-auto whitespace-nowrap">
      <Show when={macros().length} fallback={
        <Button id="search-macro-new" size="xs" disabled={props.disabled} onClick={openNew}>New Macro</Button>
      }>
        <For each={macros()}>{macro => {
          const preset = getMacroColor(macro.color)
          return <Button id={`search-macro-${macro.id}`} size="xs"
          class="search-macro-button shrink-0 max-w-40" disabled={props.disabled}
          data-macro-color={preset.id}
          data-macro-id={macro.id} draggable={!props.disabled && !storageError}
          data-macro-dragging={draggedId() === macro.id ? 'true' : undefined}
          data-macro-drop-edge={dropTarget()?.id === macro.id ? dropTarget()!.after ? 'after' : 'before' : undefined}
          onDragStart={event => startDrag(macro.id, event)} onDragEnd={endDrag}
          aria-label={`${macro.name}${macro.shortcut ? ` — ${shortcutPrefix}${macro.shortcut}` : ''}${macro.autoSpotMostPopular ? ' — search and automatically spot most popular result' : ''}`}
          aria-keyshortcuts={macro.shortcut ? `${isMac ? 'Meta' : 'Control'}+${macro.shortcut}` : undefined}
          style={{ '--macro-bg': preset.background, '--macro-indicator': preset.indicator }}
          title={`${macro.name}${macro.shortcut ? ` · ${shortcutPrefix}${macro.shortcut}` : ''}\n${macro.searchTerm}\nClip Gain ${clipGainLabel(macro.clipGainDb)}${macro.autoSpotMostPopular ? '\nAutomatically spots the most popular result in Pro Tools' : ''}${macro.autoSpotMostPopular && macro.spotRegion ? `\nSource region ${formatRegionTime(macro.spotRegion.start)}–${formatRegionTime(macro.spotRegion.end)}` : ''}\nDrag to reorder · Right-click to edit, move or add a macro`}
          onClick={event => {
            if (draggedId() || performance.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); return }
            props.onRun(macro)
          }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation();
            if (!props.disabled) setMenu({ id: macro.id, x: event.clientX, y: event.clientY }) }}>
          <span class="search-macro-label">{macro.name}</span>
          <Show when={macro.shortcut || macro.autoSpotMostPopular}>
            <span class="macro-indicators" aria-hidden="true">
              <Show when={macro.shortcut}><span class="macro-symbol-badge macro-shortcut-badge">{macro.shortcut}</span></Show>
              <Show when={macro.autoSpotMostPopular}>
                <span class="macro-symbol-badge macro-auto-spot-badge"><ArrowDownToLine size={12} stroke-width={1.8} /></span>
              </Show>
            </span>
          </Show>
        </Button>}}</For>
      </Show>
    </div>
    <span role="status" class="sr-only">{orderNotice()}</span>
    <ContextMenu id="search-macro-context-menu" isOpen={!!menu()} x={menu()?.x ?? 0} y={menu()?.y ?? 0}
      onClose={() => setMenu(undefined)} items={menuItems()} />
    <Show when={editor()} keyed>{macro => <MacroEditor macro={macro} macros={macros()} storageError={storageError}
      existing={macros().some(value => value.id === macro.id)} onClose={() => setEditor(undefined)}
      onSave={save} onDelete={() => remove(macro.id)} />}</Show>
  </>
}
