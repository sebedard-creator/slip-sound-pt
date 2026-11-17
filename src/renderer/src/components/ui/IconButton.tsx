import { JSX, mergeProps, splitProps } from 'solid-js';

export interface IconButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  tooltip?: string;
  children: JSX.Element;
}

export function IconButton(rawProps: IconButtonProps) {
  const props = mergeProps({ size: 'sm', active: false }, rawProps);
  const [, rest] = splitProps(props, ['active', 'size', 'tooltip', 'children', 'class']);

  const sizeClasses = {
    xs: 'w-7 h-7 min-w-[28px] min-h-[28px] text-md',
    sm: 'w-8 h-8 min-w-[32px] min-h-[32px] text-md',
    md: 'w-9 h-9 min-w-[36px] min-h-[36px] text-md',
    lg: 'w-10 h-10 min-w-[40px] min-h-[40px] text-md',
  }[props.size];

  return (
    <button
      type="button"
      title={props.tooltip}
      class={`inline-flex items-center justify-center transition-all select-none border rounded-[var(--ui-radius)] focus:outline-none focus:ring-1 focus:ring-[#aac0d3] cursor-pointer ${sizeClasses} ${
        props.active
          ? 'bg-[#475d71] text-white border-[#475d71] shadow-[0_1px_2px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.2)] font-semibold'
          : 'bg-[#505d6b] hover:bg-[#5c6b7b] active:bg-[#46515d] text-[#eff4f8] border-[#535f6c] shadow-[0_1px_2px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.08)]'
      } ${rawProps.class || ''}`}
      {...rest}
    >
      {props.children}
    </button>
  );
}
