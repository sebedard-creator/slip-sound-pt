import { createUniqueId } from 'solid-js'
import type { JSX } from 'solid-js'
import { AudioLines, AudioWaveform, Ear, Merge, MessageSquare } from 'lucide-solid'

export function ClapTextSearchIcon(props: { size?: number } = {}): JSX.Element {
  const size = (): number => props.size ?? 24
  return <span class="relative block shrink-0" style={{ width: `${size()}px`, height: `${size()}px` }} aria-hidden="true">
    <MessageSquare size={size()} stroke-width={1.8} class="block" />
    <AudioLines size={size() / 2} stroke-width={2} class="absolute" style={{ left: `${size() / 4}px`, top: `${size() * 5 / 24}px` }} />
  </span>
}

export const audioControlColors = {
  mono: '#6BDC9A',
  autoPlay: '#E3CC66',
  loop: '#7D9CDA',
  inactive: '#777777'
} as const

export function SumToMonoIcon(): JSX.Element {
  return <Merge size={18} stroke-width={2.1} aria-hidden="true" style={{ transform: 'rotate(180deg)' }} />
}

export function ExportAsRegionIcon(props: { active: boolean }): JSX.Element {
  return <span class="relative block w-6 h-6 shrink-0" aria-hidden="true">
    <AudioWaveform size={24} stroke-width={1.6} style={{ display: 'block', color: audioControlColors.inactive,
      transform: 'scaleY(.7)', 'transform-origin': 'center',
      'clip-path': props.active ? 'none' : 'inset(0 6px)' }} />
    <span class="absolute" style={{ top: '3px', bottom: '3px', left: '5px', right: '5px',
      border: '1.5px solid #C4A0EF', 'border-radius': '1.5px', background: '#C4A0EF66',
      visibility: props.active ? 'visible' : 'hidden' }} />
    <AudioWaveform size={24} stroke-width={1.6} class="absolute inset-0" style={{ color: '#EEE5FB',
      transform: 'scaleY(.7)', 'transform-origin': 'center', 'clip-path': 'inset(0 6px)',
      visibility: props.active ? 'visible' : 'hidden' }} />
  </span>
}

export function SpectralIcon(props: { active: boolean }): JSX.Element {
  const gradientId = `spectral-gradient-${createUniqueId()}`
  return <>
    <svg width="0" height="0" class="absolute" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="2" y1="0" x2="22" y2="0">
          <stop offset="0%" stop-color="#EF635C" />
          <stop offset="20%" stop-color="#EFA653" />
          <stop offset="40%" stop-color="#E3CC66" />
          <stop offset="60%" stop-color="#8BC780" />
          <stop offset="80%" stop-color="#55B8C5" />
          <stop offset="100%" stop-color="#6482D8" />
        </linearGradient>
      </defs>
    </svg>
    <AudioLines size={16} aria-hidden="true" stroke={props.active ? `url(#${gradientId})` : 'currentColor'} />
  </>
}

export function EarProtectionIcon(props: { active: boolean }): JSX.Element {
  const gradientId = `ear-protection-gradient-${createUniqueId()}`
  return <>
    <svg width="0" height="0" class="absolute" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="12" y1="2" x2="12" y2="22">
          <stop offset="0%" stop-color="#D96B58" />
          <stop offset="50%" stop-color="#E9A04D" />
          <stop offset="100%" stop-color="#E1CD75" />
        </linearGradient>
      </defs>
    </svg>
    <Ear size={18} stroke-width={1.8} aria-hidden="true" stroke={props.active ? `url(#${gradientId})` : 'currentColor'} />
  </>
}
