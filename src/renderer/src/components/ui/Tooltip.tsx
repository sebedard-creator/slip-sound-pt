import { createSignal, onCleanup } from 'solid-js'
import type { JSX } from 'solid-js'

export function Tooltip(props: {
  id: string
  label: string
  text: string
  disabled?: boolean
  placement?: 'above' | 'below'
  children: JSX.Element
}): JSX.Element {
  const [open, setOpen] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let dismissed = false

  function hide(): void {
    clearTimeout(timer); timer = undefined; setOpen(false)
  }
  function showLater(): void {
    if (dismissed) return
    clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; setOpen(true) }, 500)
  }
  function dismiss(): void { dismissed = true; hide() }
  function leave(): void { dismissed = false; hide() }
  onCleanup(() => clearTimeout(timer))

  return <span id={`${props.id}-hint`} class="relative inline-flex shrink-0" role="group" aria-label={props.label}
    tabindex={props.disabled ? 0 : undefined} aria-describedby={`${props.id}-tooltip`}
    onMouseEnter={() => { dismissed = false; showLater() }} onMouseLeave={leave}
    onFocusIn={showLater} onFocusOut={leave}
    onPointerDown={dismiss} onClick={dismiss}
    onKeyDown={event => {
      if (event.key === 'Escape' && (open() || timer)) { event.stopPropagation(); dismiss() }
      if (event.key === 'Enter' || event.code === 'Space' || event.key === ' ') {
        event.stopPropagation()
        if (props.disabled) { event.preventDefault(); dismissed = false; showLater() }
        else dismiss()
      }
    }}>
    {props.children}
    <span id={`${props.id}-tooltip`} role="tooltip" hidden={!open()}
      class={`absolute right-0 ${props.placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-2'} w-72 max-w-[80vw] whitespace-normal [overflow-wrap:anywhere] text-left rounded-[3px] border border-[var(--border-color)] bg-[var(--bg-panel)] px-3 py-2 text-sm text-[var(--text-main)] shadow-xl z-50 pointer-events-none`}>
      {props.text}
    </span>
  </span>
}
