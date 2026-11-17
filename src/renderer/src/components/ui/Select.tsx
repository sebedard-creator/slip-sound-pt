import { mergeProps } from 'solid-js';
import { ChevronDown } from 'lucide-solid';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  id?: string;
  value: string;
  options: SelectOption[] | string[];
  onChange?: (val: string) => void;
  disabled?: boolean;
  class?: string;
}

export function Select(rawProps: SelectProps) {
  const props = mergeProps({ disabled: false }, rawProps);

  const normalizedOptions = () => {
    return props.options.map((opt) => (typeof opt === 'string' ? { value: opt, label: opt } : opt));
  };

  return (
    <div
      class={`relative inline-flex items-center h-8 min-h-[32px] bg-[#333d48] border border-[#535f6c] hover:border-[#505d6b] focus-within:border-[#aac0d3] focus-within:ring-1 focus-within:ring-[#aac0d3] text-[#eff4f8] text-md transition-colors rounded-[var(--ui-radius)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)] ${
        props.disabled ? 'opacity-40 pointer-events-none' : ''
      } ${props.class || ''}`}
    >
      <select
        id={props.id}
        value={props.value}
        onChange={(e) => props.onChange?.(e.currentTarget.value)}
        disabled={props.disabled}
        class="w-full h-full bg-transparent appearance-none pl-3 pr-8 text-md text-[#eff4f8] focus:outline-none cursor-pointer"
      >
        {normalizedOptions().map((opt) => (
          <option value={opt.value} class="bg-[#39434e] text-[#eff4f8]">
            {opt.label}
          </option>
        ))}
      </select>
      <span class="absolute right-2 pointer-events-none text-[#c1cbd5]">
        <ChevronDown size={13} />
      </span>
    </div>
  );
}
