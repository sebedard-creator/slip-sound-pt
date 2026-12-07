import { For, JSX, Show, createEffect, createSignal, onCleanup } from 'solid-js';

export interface MenuItem {
  id: string;
  label?: string;
  title?: string;
  shortcut?: string;
  icon?: (props: { size?: number }) => JSX.Element;
  danger?: boolean;
  disabled?: boolean;
  isDivider?: boolean;
  onClick?: () => void;
}

export interface ContextMenuProps {
  isOpen: boolean;
  x: number;
  y: number;
  onClose: () => void;
  items: MenuItem[];
  id?: string;
  class?: string;
}

export function ContextMenu(props: ContextMenuProps): JSX.Element {
  let menu: HTMLDivElement | undefined;
  // Opened near the right or bottom edge, the menu flips so it stays on screen.
  const [pos, setPos] = createSignal({ left: 0, top: 0 });

  createEffect(() => {
    if (!props.isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    setPos({ left: props.x, top: props.y });
    let disposed = false;
    queueMicrotask(() => {
      if (disposed || !menu?.isConnected || !props.isOpen) return;
      const r = menu.getBoundingClientRect();
      const left = props.x + r.width > window.innerWidth - 4 ? Math.max(4, props.x - r.width) : props.x;
      const top = props.y + r.height > window.innerHeight - 4 ? Math.max(4, props.y - r.height) : props.y;
      setPos({ left, top });
      menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    });
    const onKey = (e: KeyboardEvent): void => {
      // The menu is on top, so it alone handles keys while open.
      e.stopImmediatePropagation();
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        props.onClose();
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const buttons = Array.from(menu?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        if (!buttons.length) return;
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const index = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
          : (current + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[index]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      disposed = true;
      window.removeEventListener('keydown', onKey, true);
      if (previous?.isConnected) previous.focus();
    });
  });

  return (
    <Show when={props.isOpen}>
      <div
        id={props.id ? `${props.id}-overlay` : undefined}
        class="fixed inset-0 z-50"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) props.onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onClose();
        }}
      >
        <div
          id={props.id}
          role="menu"
          ref={menu}
          class={`absolute z-50 min-w-60 max-w-80 bg-[var(--bg-panel)] border border-[var(--border-color)] rounded-[3px] p-1 text-md select-none ${props.class ?? ''}`}
          style={{
            left: `${pos().left}px`,
            top: `${pos().top}px`,
            'box-shadow': '0 10px 25px -5px rgba(0, 0, 0, 0.8)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <For each={props.items}>
            {(item) => {
              if (item.isDivider) {
                return <div class="h-px bg-[var(--border-color)] my-1" />;
              }

              const Icon = item.icon;
              return (
                <button
                  type="button"
                  role="menuitem"
                  id={item.id}
                  title={item.title}
                  disabled={item.disabled}
                  onClick={() => {
                    props.onClose();
                    item.onClick?.();
                  }}
                  class={`w-full h-8 flex items-center justify-between gap-3 px-2.5 rounded-[3px] transition-colors cursor-pointer ${
                    item.disabled
                      ? 'opacity-40 pointer-events-none'
                      : item.danger
                        ? 'text-red-300 hover:bg-red-500/20'
                        : 'text-[var(--text-main)] hover:bg-[var(--accent-color)] hover:text-[var(--accent-text)]'
                  }`}
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-4 flex items-center justify-center shrink-0">{Icon && <Icon size={13} />}</span>
                    <span class="truncate">{item.label}</span>
                  </div>
                  {item.shortcut && <span class="font-mono opacity-60 shrink-0">{item.shortcut}</span>}
                </button>
              );
            }}
          </For>
        </div>
      </div>
    </Show>
  );
}
