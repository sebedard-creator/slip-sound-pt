import { Show } from 'solid-js';
import { ProgressBar } from '../ui/ProgressBar';
import { RefreshCwIcon } from '../icons';

export interface ScanningOverlayProps {
  isOpen: boolean;
  progress: { done: number; total: number } | null;
  progressPct: number;
}

export function ScanningOverlay(props: ScanningOverlayProps) {
  return (
    <Show when={props.isOpen}>
      <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs select-none">
        <div class="bg-[var(--bg-panel)] border border-[var(--border-color)] rounded-[3px] p-5 flex flex-col items-center gap-3 w-80 shadow-2xl">
          <RefreshCwIcon size={24} class="animate-spin text-[var(--accent-color)]" />
          <div class="text-[var(--text-main)] font-bold text-md uppercase tracking-wider">Scanning Sound Library…</div>
          <div class="w-full">
            <ProgressBar
              value={props.progressPct}
              statusText={props.progress ? `${props.progress.done} files checked` : 'Scanning directory…'}
            />
          </div>
        </div>
      </div>
    </Show>
  );
}
