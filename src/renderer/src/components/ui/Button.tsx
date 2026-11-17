import { JSX, mergeProps, splitProps } from 'solid-js';

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'outline' | 'accent';
  size?: 'xs' | 'sm' | 'md';
  active?: boolean;
  icon?: JSX.Element;
  children?: JSX.Element;
}

export function Button(rawProps: ButtonProps) {
  const props = mergeProps({ variant: 'default', size: 'sm', active: false }, rawProps);
  const [, rest] = splitProps(props, ['variant', 'size', 'active', 'icon', 'children', 'class']);

  const sizeClasses = {
    xs: 'h-7 min-h-[28px] px-2.5 text-md gap-1',
    sm: 'h-8 min-h-[32px] px-3.5 text-md gap-1.5',
    md: 'h-9 min-h-[36px] px-4 text-md gap-2',
  }[props.size];

  const variantClasses = () => {
    if (props.active) {
      return 'bg-[#aac0d3] text-[#212a33] border border-[#475d71] shadow-[0_1px_2px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.2)] font-semibold';
    }
    switch (props.variant) {
      case 'primary':
        return 'bg-[#aac0d3] hover:bg-[#c2d3e2] active:bg-[#94adc3] text-[#212a33] border border-[#475d71] shadow-[0_1px_2px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.2)] font-semibold';
      case 'ghost':
        return 'bg-transparent hover:bg-white/10 active:bg-black/20 text-[#eff4f8] border border-transparent';
      case 'outline':
        return 'bg-transparent hover:bg-[#505d6b] text-[#eff4f8] border border-[#535f6c] hover:border-[#2a2d32]';
      case 'accent':
        return 'bg-[#aac0d3] hover:bg-[#c2d3e2] active:bg-[#94adc3] text-[#212a33] border border-[#475d71] shadow-[0_1px_2px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.2)] font-semibold';
      case 'default':
      default:
        return 'bg-[#505d6b] hover:bg-[#5c6b7b] active:bg-[#46515d] text-[#eff4f8] border border-[#535f6c] shadow-[0_1px_2px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.08)]';
    }
  };

  return (
    <button
      type="button"
      class={`inline-flex items-center justify-center font-medium transition-all select-none rounded-[var(--ui-radius)] focus:outline-none focus:ring-1 focus:ring-[#aac0d3] disabled:opacity-40 disabled:pointer-events-none cursor-pointer ${sizeClasses} ${variantClasses()} ${rawProps.class || ''}`}
      {...rest}
    >
      {props.icon && <span class="shrink-0 flex items-center">{props.icon}</span>}
      {props.children && <span>{props.children}</span>}
    </button>
  );
}
