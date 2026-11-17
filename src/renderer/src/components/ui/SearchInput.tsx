import { TextInput } from './TextInput';
import { Search, X } from 'lucide-solid';

export interface SearchInputProps {
  id?: string;
  value: string;
  onInput: (val: string) => void;
  placeholder?: string;
  label?: string;
  prominent?: boolean;
  count?: { current: number; total?: number };
  onClear?: () => void;
  class?: string;
  ref?: HTMLInputElement | ((el: HTMLInputElement) => void);
  autofocus?: boolean;
}

export function SearchInput(props: SearchInputProps) {
  return (
    <div class={`relative ${props.class || ''}`}>
      <TextInput
        id={props.id}
        ref={props.ref}
        aria-label={props.label}
        class={props.prominent ? 'library-search-field' : undefined}
        autofocus={props.autofocus}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        placeholder={props.placeholder || 'Filter items...'}
        prefix={<Search size={props.prominent ? 18 : 13} class={props.prominent ? 'text-[var(--accent-color)]' : 'text-[#c1cbd5]'} />}
        suffix={
          <div class="flex items-center gap-1.5">
            {props.count && (
              <span class="text-md font-mono text-[#c1cbd5] bg-[#39434e] px-2 py-0.5 rounded-[2px] border border-[#535f6c]">
                {props.count.current}/{props.count.total ?? '…'}
              </span>
            )}
            {props.value && (
              <button
                type="button"
                onClick={() => {
                  props.onInput('');
                  props.onClear?.();
                }}
                class="hover:text-white text-[#c1cbd5] transition-colors p-0.5"
                title="Clear search"
              >
                <X size={12} />
              </button>
            )}
          </div>
        }
      />
    </div>
  );
}
