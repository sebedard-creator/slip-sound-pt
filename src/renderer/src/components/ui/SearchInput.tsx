import { TextInput } from './TextInput'
import { Search, X } from 'lucide-solid'

export interface SearchInputProps {
  id?: string
  value: string
  onInput: (val: string) => void
  onSubmit?: () => void
  placeholder?: string
  label?: string
  error?: string
  prominent?: boolean
  count?: { current: number; total?: number }
  onClear?: () => void
  class?: string
  ref?: HTMLInputElement | ((el: HTMLInputElement) => void)
  autofocus?: boolean
}

export function SearchInput(props: SearchInputProps) {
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
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (props.onSubmit && e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            props.onSubmit()
          }
        }}
        placeholder={props.placeholder || 'Filter items...'}
        prefix={
          <Search
            size={props.prominent ? 18 : 13}
            class={props.prominent ? 'text-[var(--accent-color)]' : 'text-[var(--text-muted)]'}
          />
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
    </div>
  )
}
