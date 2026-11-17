import { JSX, mergeProps, splitProps } from 'solid-js';

export interface TextInputProps extends Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'prefix'> {
  prefix?: JSX.Element;
  suffix?: JSX.Element;
}

export function TextInput(rawProps: TextInputProps) {
  const props = mergeProps({ type: 'text' }, rawProps);
  const [, rest] = splitProps(props, ['prefix', 'suffix', 'class']);

  return (
    <div
      class={`flex items-center h-8 min-h-[32px] bg-[#333d48] border border-[#535f6c] focus-within:border-[#aac0d3] focus-within:ring-1 focus-within:ring-[#aac0d3] px-2.5 gap-2 transition-colors rounded-[var(--ui-radius)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)] ${
        rawProps.class || ''
      }`}
    >
      {props.prefix && <span class="text-[#c1cbd5] text-md shrink-0 flex items-center">{props.prefix}</span>}
      <input
        class="w-full bg-transparent text-[#eff4f8] text-md placeholder:text-[#c1cbd5]/60 focus:outline-none"
        {...rest}
      />
      {props.suffix && <span class="text-[#c1cbd5] text-md shrink-0 flex items-center">{props.suffix}</span>}
    </div>
  );
}
