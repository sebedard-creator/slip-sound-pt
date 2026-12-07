import { Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { Fingerprint, Infinity as InfinityIcon } from 'lucide-solid'
import { audioControlColors, ExportAsRegionIcon, SpectralIcon, SumToMonoIcon } from '../AudioControlIcons'
import type { SoundRow } from '../../../../preload/index'
import { Badge } from '../ui/Badge'
import { IconButton } from '../ui/IconButton'
import { Button } from '../ui/Button'
import { Tooltip } from '../ui/Tooltip'
import { DatabaseIcon, FileAudioIcon, HelpCircleIcon, ZapIcon } from '../icons'

export interface WorkstationStatusBarProps {
  folder: { folder: string; count: number } | null
  resultsCount: number
  similaritySignatures?: number
  multiSelectedCount: number
  selectionProgress?: { done: number; total: number }
  sumToMono: boolean
  onSumToMonoChange: (enabled: boolean) => void
  exportAsRegion: boolean
  onExportAsRegionChange: (enabled: boolean) => void
  directSpotBusy: boolean
  autoPlay: boolean
  loopPlayback: boolean
  spectral: boolean
  onToggleSpectral: () => void
  onToggleAutoPlay: () => void
  onToggleLoopPlayback: () => void
  onOpenHelp: () => void
  onOpenLibraries?: () => void
  libraryBusy?: boolean
  selectedRow: SoundRow | null
}

export function WorkstationStatusBar(props: WorkstationStatusBarProps): JSX.Element {
  const libraryName = (): string => props.folder?.folder.split(/[/\\]/).filter(Boolean).pop() || props.folder?.folder || ''
  return (
    <footer
      id="workstation-status-bar"
      class="h-8 min-h-[32px] bg-[var(--bg-panel-header)] border-t border-[var(--border-color)] px-3 flex items-center justify-between text-md text-[var(--text-muted)] select-none shrink-0"
    >
      {/* Left Section: Library and Count Info */}
      <div id="status-bar-left-section" class="flex items-center gap-3 min-w-0 flex-1">
        <Show when={props.selectedRow}>
          <div
            id="status-bar-filename"
            class="flex items-center gap-1.5 min-w-0 max-w-[30vw] text-[var(--text-main)] font-medium"
            title={props.selectedRow!.path}
          >
            <FileAudioIcon size={12} class="shrink-0 text-[var(--accent-color)]" />
            <span class="truncate">{props.selectedRow!.filename}</span>
          </div>
        </Show>
        <Show
          when={props.folder}
          fallback={
            <div
              id="status-bar-ready-indicator"
              class="flex items-center gap-1.5 text-md text-[var(--text-muted)]"
            >
              <DatabaseIcon size={12} />
              <span>Ready</span>
            </div>
          }
        >
          <Show when={props.onOpenLibraries} fallback={
            <div id="status-bar-folder-label" class="flex items-center gap-1.5 min-w-0 text-md text-[var(--text-main)] font-medium"
              title={props.folder!.folder}>
              <DatabaseIcon size={12} class="text-[var(--accent-color)]" />
              <span class="max-w-[200px] truncate">{libraryName()}</span>
            </div>
          }>
            <Button id="status-bar-folder-label" size="xs"
              class="min-w-0 max-w-[220px] [&>span]:min-w-0 [&>span]:truncate"
              icon={<DatabaseIcon size={12} class="text-[var(--accent-color)]" />}
              disabled={props.libraryBusy}
              aria-label={`Browse Local Libraries — ${libraryName()}`}
              title={`Browse Local Libraries\n${props.folder!.folder}`}
              onClick={props.onOpenLibraries}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ' || event.code === 'Space') event.stopPropagation() }}>
              {libraryName()}
            </Button>
          </Show>

          {/* The search box shows how many match; this is the library's size. */}
          <div
            id="status-bar-total-sounds"
            class="text-md text-[var(--text-muted)] tabular-nums shrink-0 flex items-center gap-3"
          >
            <span>{props.folder!.count.toLocaleString()} sounds</span>
            <Show when={props.similaritySignatures !== undefined}>
              <span id="status-bar-similarity-signatures" class="inline-flex items-center gap-1.5"
                title="Saved Similarity signatures for this library. Update or resume analysis in Settings → Similarity Engine. Changed files may need analysis again even if the counts match.">
                <Fingerprint size={12} aria-hidden="true" />
                <span>{props.similaritySignatures!.toLocaleString()} signatures</span>
              </span>
            </Show>
          </div>

          <Show when={props.selectionProgress}>
            {(progress) => (
              <span
                role="status"
                class="tabular-nums truncate"
                title="Press Escape to cancel selection"
              >
                Selecting {progress().done.toLocaleString()} / {progress().total.toLocaleString()} ·
                Esc
              </span>
            )}
          </Show>

          <Show when={props.multiSelectedCount > 0}>
            <Badge
              id="status-bar-selected-badge"
              variant="accent"
              class="text-md py-0 px-1.5 font-bold"
            >
              {props.multiSelectedCount} selected
            </Badge>
          </Show>
        </Show>
      </div>

      {/* Right Section: Toggles & Sound Specs */}
      <div id="status-bar-right-section" class="flex items-center gap-2 shrink-0">
        <div id="status-bar-transfer-options" class="flex items-center gap-3 whitespace-nowrap" onKeyDown={event => event.stopPropagation()}>
            <Tooltip id="waveform-sum-to-mono" label="Sum to Mono" placement="above"
              text={`Sum to Mono ${props.sumToMono ? 'ON' : 'OFF'} — Average all source channels into one mono channel, attenuating by the channel count. Applies to playback, exports and Pro Tools.`}>
              <IconButton id="waveform-sum-to-mono" size="xs" active={props.sumToMono}
                aria-label="Sum to Mono" aria-pressed={props.sumToMono}
                aria-describedby="waveform-sum-to-mono-tooltip"
                onClick={() => props.onSumToMonoChange(!props.sumToMono)}
                style={{ color: props.sumToMono ? audioControlColors.mono : audioControlColors.inactive }}>
                <SumToMonoIcon />
              </IconButton>
            </Tooltip>
            <Tooltip id="waveform-export-as-region" label="Export as Region" placement="above" disabled={props.directSpotBusy}
              text={`Export as Region ${props.exportAsRegion ? 'ON' : 'OFF'} — ${props.exportAsRegion
                ? 'Keep the full source for editable handles in Pro Tools.'
                : 'Export only the SS selection as a new WAV.'} Without a selection, the whole sound is sent.`}>
              <IconButton id="waveform-export-as-region" size="xs" active={props.exportAsRegion}
                aria-label="Export as Region" aria-pressed={props.exportAsRegion}
                aria-describedby="waveform-export-as-region-tooltip" disabled={props.directSpotBusy}
                onClick={() => props.onExportAsRegionChange(!props.exportAsRegion)}>
                <ExportAsRegionIcon active={props.exportAsRegion} />
              </IconButton>
            </Tooltip>
        </div>
        <Tooltip id="status-bar-spectral-btn" label="Spectral" placement="above"
          text="Spectral — Overlay a time/frequency view on the waveform. Red: low frequencies; blue: high frequencies (40 Hz–16 kHz). Visual only; playback and Spot are unchanged.">
        <IconButton id="status-bar-spectral-btn" size="xs" active={props.spectral}
          aria-describedby="status-bar-spectral-btn-tooltip"
          aria-label="Spectral" aria-pressed={props.spectral} onClick={props.onToggleSpectral}>
          <SpectralIcon active={props.spectral} />
        </IconButton>
        </Tooltip>
        <Tooltip id="status-bar-autoplay-btn" label="AutoPlay" placement="above"
          text={`AutoPlay ${props.autoPlay ? 'ON' : 'OFF'} — Automatically audition sounds when browsing or seeking. Multiple selected results suppress AutoPlay. Toggle with Option+A / Alt+A.`}>
          <IconButton id="status-bar-autoplay-btn" size="xs" active={props.autoPlay}
            aria-label={`Auto-play ${props.autoPlay ? 'on' : 'off'}`} aria-pressed={props.autoPlay}
            aria-describedby="status-bar-autoplay-btn-tooltip" onClick={props.onToggleAutoPlay}
            style={{ color: props.autoPlay ? audioControlColors.autoPlay : audioControlColors.inactive }}>
            <ZapIcon size={16} />
          </IconButton>
        </Tooltip>
        <Tooltip id="status-bar-loop-btn" label="Loop Playback" placement="above"
          text={`Loop Playback ${props.loopPlayback ? 'ON' : 'OFF'} — ${props.loopPlayback ? 'Repeat the selected region, or the whole sound without a selection.' : 'Play the selection or whole sound once, then stop.'} Listening only; Pro Tools transfers use the selected source normally.`}>
          <IconButton id="status-bar-loop-btn" size="xs" active={props.loopPlayback}
            aria-label={`Loop Playback ${props.loopPlayback ? 'on' : 'off'}`} aria-pressed={props.loopPlayback}
            aria-describedby="status-bar-loop-btn-tooltip" onClick={props.onToggleLoopPlayback}
            style={{ color: props.loopPlayback ? audioControlColors.loop : audioControlColors.inactive }}>
            <InfinityIcon size={16} aria-hidden="true" />
          </IconButton>
        </Tooltip>
        <IconButton
          id="status-bar-quick-help-btn"
          size="xs"
          aria-label="Quick Help"
          aria-haspopup="dialog"
          tooltip="Quick Help (? / F1)"
          onClick={props.onOpenHelp}
        >
          <HelpCircleIcon size={15} />
        </IconButton>
      </div>
    </footer>
  )
}
