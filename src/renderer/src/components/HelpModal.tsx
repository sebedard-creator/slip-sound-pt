import { Modal } from './ui/Modal'
import { Button } from './ui/Button'
import { Kbd } from './ui/Kbd'
import { HelpCircle, Keyboard, MousePointer, AudioWaveform, FileAudio, Search } from 'lucide-solid'

export default function HelpModal(props: { isOpen: boolean; onClose: () => void }) {
  return (
    <Modal
      id="help-modal"
      isOpen={props.isOpen}
      onClose={props.onClose}
      title="SlipSound Quick Guide & Hotkeys"
      icon={<HelpCircle size={15} />}
      width="780px"
      footer={
        <div id="help-modal-footer" class="w-full flex items-center justify-between">
          <span class="text-md text-[var(--text-muted)] font-mono">
            Press <Kbd>Esc</Kbd> or click outside to dismiss
          </span>
          <Button id="help-modal-btn-got-it" variant="primary" size="sm" onClick={props.onClose}>
            Got It
          </Button>
        </div>
      }
    >
      <div id="help-modal-content-grid" class="grid grid-cols-1 md:grid-cols-2 gap-3 text-md">
        {/* Card 1: Keyboard Hotkeys */}
        <div
          id="help-card-hotkeys"
          class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2"
        >
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <Keyboard size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Keyboard Navigation & Playback</span>
          </div>
          <p class="text-md text-[var(--text-muted)]">
            Audition sounds and navigate rapidly without leaving the keyboard.
          </p>

          <div class="flex flex-col gap-1.5 mt-1 font-mono text-md">
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Play / Pause</span>
              <Kbd>Space</Kbd>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Next / Previous Sound</span>
              <div class="flex gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
              </div>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Jump Top / Bottom</span>
              <div class="flex gap-1">
                <Kbd>Home</Kbd>
                <Kbd>End</Kbd>
              </div>
            </div>
            <p class="text-sm text-[var(--text-muted)]">
              Home / End reaches the first / last matching sound, including pages not yet loaded.
            </p>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Select All Filtered</span>
              <div class="flex gap-1">
                <Kbd>Ctrl</Kbd>+<Kbd>A</Kbd>
              </div>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Focus Search</span>
              <div class="flex gap-1">
                <Kbd>F</Kbd> / <Kbd>⌘</Kbd>+<Kbd>F</Kbd> / <Kbd>Ctrl</Kbd>+<Kbd>F</Kbd>
              </div>
            </div>
            <p class="text-sm text-[var(--text-muted)]">
              F works outside text fields. ⌘F / Ctrl+F also works while typing, within Slip Sound.
            </p>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Open Sound Folder</span>
              <div class="flex gap-1">
                <Kbd>Ctrl</Kbd>+<Kbd>O</Kbd>
              </div>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">More actions for a sound</span>
              <span class="text-[var(--text-muted)]">Right-click</span>
            </div>

            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Reset Varispeed to 0%</span>
              <span>
                <Kbd>Option</Kbd> + Click slider
              </span>
            </div>

            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Toggle Auto-Play</span>
              <div class="flex gap-1">
                <Kbd>Alt</Kbd>+<Kbd>A</Kbd>
              </div>
            </div>
            <div class="flex items-center justify-between py-0.5">
              <span class="text-[var(--text-main)]">Toggle Guide</span>
              <Kbd>?</Kbd>
            </div>
          </div>
        </div>

        {/* Card 2: Multi-Selection & Range Select */}
        <div class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2">
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <MousePointer size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Multi-Select & Range Selection</span>
          </div>
          <p class="text-md text-[var(--text-muted)]">
            Select multiple library results. Successfully spotted sounds keep a subtle white
            highlight until Slip Sound restarts.
          </p>

          <div class="bg-black/30 border border-[var(--border-color)] rounded-[2px] p-2 flex flex-col gap-1 font-mono text-md">
            <div class="flex items-center justify-between px-1.5 py-0.5 rounded bg-[var(--accent-color)]/20 text-[var(--accent-color)]">
              <div class="flex items-center gap-1.5">
                <FileAudio size={12} />
                <span>sound_kick_01.wav</span>
              </div>
              <span class="text-md uppercase font-bold">Active</span>
            </div>
            <div class="flex items-center justify-between px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-main)]">
              <div class="flex items-center gap-1.5">
                <FileAudio size={12} class="opacity-60" />
                <span>sound_kick_02.wav</span>
              </div>
              <span class="text-md text-[var(--text-muted)]">In Range</span>
            </div>
            <div class="flex items-center justify-between px-1.5 py-0.5 rounded bg-white/5 text-[var(--text-main)]">
              <div class="flex items-center gap-1.5">
                <FileAudio size={12} class="opacity-60" />
                <span>sound_kick_03.wav</span>
              </div>
              <span class="text-md text-[var(--accent-color)]">Shift+Click</span>
            </div>
          </div>

          <div class="flex flex-col gap-1 text-md text-[var(--text-muted)] mt-1">
            <div>
              <strong class="text-[var(--text-main)]">Click:</strong> Browse a sound (auto-plays if
              enabled, without an active waveform region).
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Double-Click:</strong> Always plays sound
              immediately.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Shift + Click:</strong> Selects a contiguous
              range of sounds.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Ctrl / Cmd + Click:</strong> Toggles
              individual sounds in/out of selection.
            </div>
          </div>
        </div>

        {/* Card 4: Waveform Selection & Spot */}
        <div class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2">
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <AudioWaveform size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Waveform Selection & Spot</span>
          </div>
          <p class="text-md text-[var(--text-muted)]">
            Select and audition a region before sending it to Pro Tools.
          </p>

          <div class="bg-black/30 border border-[var(--border-color)] rounded-[2px] p-2 flex items-end justify-center gap-1 h-12">
            <div class="w-2 bg-white/20 h-4 rounded-xs" />
            <div class="w-2 bg-white/20 h-7 rounded-xs" />
            <div class="w-2 bg-[var(--accent-color)] h-10 rounded-xs" />
            <div class="w-2 bg-[var(--accent-color)] h-9 rounded-xs" />
            <div class="w-2 bg-[var(--accent-color)] h-6 rounded-xs" />
            <div class="w-2 bg-white/20 h-3 rounded-xs" />
          </div>

          <div class="flex flex-col gap-1 text-md text-[var(--text-muted)] mt-1">
            <div>
              <strong class="text-[var(--text-main)]">Click to Seek:</strong> Click anywhere on the
              waveform to seek immediately.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Drag Selection:</strong> Drag across audio to
              select a region.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Prepare &amp; Spot:</strong> Send the selected
              region or full sound to the active Pro Tools track.
            </div>
          </div>
        </div>
        <div
          id="help-card-search"
          class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2"
        >
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <Search size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Library Search Syntax</span>
          </div>
          <code class="block whitespace-pre-wrap break-words text-sm text-[var(--text-main)]">
            {'(outdoor*, exterior, exterieur*, "ext") passby'}
          </code>
          <p class="text-md text-[var(--text-muted)]">
            Commas or OR match alternatives. Spaces or AND require both terms. Parentheses group
            alternatives.
          </p>
          <p class="text-md text-[var(--text-muted)]">
            Unquoted words match word beginnings. A trailing * also marks a prefix. Quotes match
            exact words or consecutive words: "ext" excludes "exterior"; "pass by" keeps that word order.
          </p>
          <p class="text-md text-[var(--text-muted)]">
            wind NOT rain excludes rain. Use NOT after a positive term or group. Complete any open
            quotes or parentheses before searching. Four characters start automatic search; Enter
            also searches shorter text.
          </p>
        </div>
      </div>
    </Modal>
  )
}
