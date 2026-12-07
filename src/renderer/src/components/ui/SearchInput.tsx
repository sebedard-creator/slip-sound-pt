import { TextInput } from './TextInput'
import { ChevronDown, Search, X } from 'lucide-solid'
import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { ContextMenu, type MenuItem } from './ContextMenu'

export interface SearchInputProps {
  id?: string
  value: string
  onInput: (val: string) => void
  onSubmit?: () => void
  placeholder?: string
  label?: string
  error?: string
  prominent?: boolean
  disabled?: boolean
  count?: { current: number; total?: number }
  onClear?: () => void
  class?: string
  ref?: HTMLInputElement | ((el: HTMLInputElement) => void)
  autofocus?: boolean
  maxLength?: number
  history?: readonly MenuItem[]
  historyDisabled?: boolean
  onHistoryOpenChange?: (open: boolean) => void
}

export function SearchInput(props: SearchInputProps): JSX.Element {
  const [historyMenu, setHistoryMenu] = createSignal<{ x: number; y: number }>()
  const historyId = (): string => `${props.id ?? 'search'}-history-menu`
  createEffect(() => props.onHistoryOpenChange?.(!!historyMenu()))
  onCleanup(() => props.onHistoryOpenChange?.(false))
  const historyItems = (): MenuItem[] => props.history?.length
    ? [...props.history]
    : [{ id: 'search-history-empty', label: 'No recent searches', disabled: true }]
  return (
    <div class={`relative ${props.class || ''}`}>
      <TextInput
        id={props.id}
        ref={props.ref}
        aria-label={props.label}
        aria-invalid={Boolean(props.error)}
        aria-description={props.error}
        class={props.prominent ? 'library-search-field' : undefined}
        autofocus={props.autofocus}
        value={props.value}
        disabled={props.disabled}
        maxLength={props.maxLength}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing && e.key.toLowerCase() === 'a') {
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.select()
            return
          }
          if (props.onSubmit && e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            props.onSubmit()
          }
        }}
        placeholder={props.placeholder || 'Filter items...'}
        prefix={
          <span class="inline-flex items-center gap-1">
            <Search
              size={props.prominent ? 18 : 13}
              class={props.prominent ? 'text-[var(--accent-color)]' : 'text-[var(--text-muted)]'}
            />
            <Show when={props.history !== undefined}>
              <button id={`${props.id ?? 'search'}-history-button`} type="button"
                disabled={props.historyDisabled ?? props.disabled}
                class="inline-flex h-7 w-6 items-center justify-center rounded-[3px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-main)] focus-visible:outline-1 focus-visible:outline-[var(--accent-color)] cursor-pointer"
                title="Recent searches (last 50, including Similarity and CLAP text)" aria-label="Recent searches" aria-haspopup="menu"
                aria-expanded={!!historyMenu()} aria-controls={historyMenu() ? historyId() : undefined}
                onClick={event => {
                  const rect = event.currentTarget.getBoundingClientRect()
                  setHistoryMenu(menu => menu ? undefined : { x: rect.left, y: rect.bottom + 6 })
                }}>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </Show>
          </span>
        }
        suffix={
          <div class="flex items-center gap-1.5">
            {props.count && (
              <span class="text-md font-mono text-[var(--text-muted)] bg-[var(--bg-panel-header)] px-2 py-0.5 rounded-[2px] border border-[var(--border-color)]">
                {props.count.current}/{props.count.total ?? '…'}
              </span>
            )}
            {props.value && (
              <button
                type="button"
                disabled={props.disabled}
                onClick={() => {
                  props.onInput('')
                  props.onClear?.()
                }}
                class="hover:text-white text-[var(--text-muted)] transition-colors p-0.5"
                title="Clear search"
              >
                <X size={12} />
              </button>
            )}
          </div>
        }
      />
      <ContextMenu id={historyId()} class="search-history-menu" isOpen={!!historyMenu()}
        x={historyMenu()?.x ?? 0} y={historyMenu()?.y ?? 0} items={historyItems()}
        onClose={() => setHistoryMenu(undefined)} />
    </div>
  )
}
