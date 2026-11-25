import { Modal } from './ui/Modal'
import { Button } from './ui/Button'
import { Kbd } from './ui/Kbd'
import { APP_NAME, APP_VERSION } from '../../../shared/appInfo'
import { HelpCircle, Keyboard, MousePointer, AudioWaveform, FileAudio, Search, FolderOpen, Pencil } from 'lucide-solid'

export default function HelpModal(props: { isOpen: boolean; onClose: () => void }) {
  return (
    <Modal
      id="help-modal"
      isOpen={props.isOpen}
      onClose={props.onClose}
      title={`${APP_NAME} ${APP_VERSION} · Quick Help`}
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
            Use these shortcuts in Local with a library open. Playback, selection and single-letter
            shortcuts leave text-entry shortcuts available inside text fields.
          </p>

          <div class="flex flex-col gap-1.5 mt-1 font-mono text-md [&>div]:flex-wrap [&>div]:gap-2">
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Play / Pause</span>
              <Kbd>Space</Kbd>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Prepare & Spot</span>
              <span><Kbd>⌘B</Kbd> / <Kbd>Ctrl+B</Kbd></span>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Previous / Next Sound</span>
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
                <Kbd>⌘A</Kbd> / <Kbd>Ctrl+A</Kbd>
              </div>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Focus Search</span>
              <div class="flex gap-1">
                <Kbd>F</Kbd> / <Kbd>⌘F</Kbd> / <Kbd>Ctrl+F</Kbd>
              </div>
            </div>
            <p class="text-sm text-[var(--text-muted)]">
              F works outside text fields. ⌘F / Ctrl+F also works while typing, within {APP_NAME}.
            </p>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Open Library</span>
              <div class="flex gap-1">
                <Kbd>⌘O</Kbd> / <Kbd>Ctrl+O</Kbd>
              </div>
            </div>
            <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
              <span class="text-[var(--text-main)]">Edit Metadata</span>
              <span><Kbd>⌘I</Kbd> / <Kbd>Ctrl+I</Kbd></span>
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
              <span><Kbd>?</Kbd> / <Kbd>F1</Kbd></span>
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
            Successfully spotted sounds use bold, brighter text and a faint background until
            {' '}{APP_NAME} restarts. Popularity counts confirmed Spots and survives restarts and rescans.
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
              <strong class="text-[var(--text-main)]">Double-Click:</strong> Play an available sound,
              even with Auto-play off.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Shift + Click:</strong> Selects a contiguous
              range of sounds.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Ctrl / Cmd + Click:</strong> Toggles
              individual sounds in/out of selection.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">⌘A / Ctrl+A:</strong> Select every matching
              result, including unloaded pages. Esc stops an ongoing selection.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Columns:</strong> Click a header to sort;
              its triangle shows direction. Drag a boundary to resize, or double-click it to fit
              the longest loaded result. Duration uses mm:ss; Channel is the source channel count.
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
            Click the waveform to seek; Auto-play starts playback at the clicked position when enabled.
            Drag to select a region without starting playback. Browsing with an active waveform
            region or multiple sounds selected does not autoplay.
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
              <strong class="text-[var(--text-main)]">Waveforms:</strong> Up to eight channels are
              displayed separately. Drag the dock's top divider to adjust its height. − / + zoom
              horizontally; Full restores the whole-file view.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Vertical zoom:</strong> The left slider adds
              up to 48 dB of display gain. Normalization and this slider change the drawing only.
              Option-click or double-click resets the slider.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Volume:</strong> 0–200%, default 100%.
              Option-click or double-click resets to 100% and unmutes. Preview volume is not exported.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Varispeed:</strong> −99% to +100%, default 0%.
              Changes speed and pitch live, and applies to transferred audio. Option-click resets
              to 0%; a new search also resets it.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Sum to Mono:</strong> Average all source
              channels with 1/N gain, including LFE. Applies to listening and transferred audio.
            </div>
            <div>
              <strong class="text-[var(--text-main)]">Initial silence:</strong> Starting from the
              beginning skips digital silence automatically. Quiet sounds, internal pauses and
              explicit seeks are preserved.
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
            Search Description, Category, Library, Source, filenames and folders. Case and accents
            are ignored. All / Mono / Stereo / Poly filters channels; Poly means three or more.
          </p>
          <p class="text-md text-[var(--text-muted)]">
            Commas or OR match alternatives. Spaces or AND require both terms. Parentheses group
            alternatives.
          </p>
          <p class="text-md text-[var(--text-muted)]">
            Unquoted words match word beginnings. A trailing * also marks a prefix. Quotes match
            exact words or consecutive words: "ext" excludes "exterior"; "pass by" keeps that word order.
          </p>
          <p class="text-md text-[var(--text-muted)]">
            wind NOT rain and wind -rain exclude rain. Use NOT or minus after a positive term or group.
          </p>
          <code class="block whitespace-pre-wrap break-words text-sm text-[var(--text-main)]">
            {'roomtone -(light hum)\nroomtone -"light hum"'}
          </code>
          <p class="text-md text-[var(--text-muted)]">
            -(light hum) excludes results containing both words in any order. -"light hum" excludes
            that consecutive phrase. Chained exclusions each remove matches from the positive query.
          </p>
          <p class="text-md text-[var(--text-muted)]">
            Complete open quotes or parentheses before searching. Four characters start automatic
            search; Enter also searches shorter text. F focuses search outside text fields;
            ⌘F / Ctrl+F also works while typing, in Local or Internet, outside dialogs.
          </p>
        </div>

        <div
          id="help-card-protools"
          class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2"
        >
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <FileAudio size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Prepare &amp; Spot in Pro Tools</span>
          </div>
          <div class="flex flex-col gap-2 text-md text-[var(--text-muted)]">
            <p>
              Open and save a Pro Tools session, stop transport, enable Link Track and Edit Selection
              and Link Timeline and Edit Selection, then select one audio track and an edit cursor
              or time selection. The top-right label shows the session folder / session name.
            </p>
            <p>
              Select one available sound or waveform region, then use Prepare &amp; Spot or ⌘B / Ctrl+B.
              Allow macOS Automation if prompted. Audio matches the session sample rate and bit depth
              and is stored directly in its Audio Files folder.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Export as Region:</strong> On by default.
              Retains full processed media and editable handles. Turn it off to export only the SS
              selection as a separate WAV. A different selection has a different media identity;
              repeating an identical selection and processing can reuse it. No SS selection sends
              the full sound.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Fill:</strong> A Pro Tools time selection
              limits the placed region. A shorter sound stops at its own end, without repetition
              or padding. Export as Region keeps handles beyond the visible region.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Channels:</strong> Matching multichannel
              tracks receive interleaved media. A mono track receives stereo as .L then .R, or poly
              as numbered channels, stacked at the same position. Sum to Mono sends one averaged WAV
              to a mono track.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Smart transfer:</strong> Each interleaved
              or split representation is reused on repeat after content verification. Changed
              processing or trimmed selections create distinct media.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Progress:</strong> Cancel or Esc stops
              preparation before handoff. Once handoff starts, cancellation is unavailable. If
              placement is uncertain, check Pro Tools before retrying.
            </p>
            <p>
              Generated names use Description_Category_Library_Source, up to 150 characters including
              ID, processing/channel suffixes and extension. Truncation prioritizes Source,
              Description, Library, then Category.
            </p>
          </div>
        </div>

        <div
          id="help-card-metadata"
          class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2"
        >
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <Pencil size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Metadata &amp; Batch Editing</span>
          </div>
          <div class="flex flex-col gap-2 text-md text-[var(--text-muted)]">
            <p>
              Use ⌘I / Ctrl+I, or right-click and choose Edit Metadata… for one sound or Batch Edit
              Metadata… for multiple sounds. Edit Description, Category, Library and Source in
              WAV/BWF files, including split members.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Single sound:</strong> Cancel discards
              the draft; Save writes the original file metadata. Description is limited to 256 UTF-8
              bytes. Audio samples are preserved and the index refreshes after saving.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Batch tools:</strong> Set, Append/Prepend,
              field Copy, Add # and Remove characters from the beginning/end. Fields include Filename;
              copying from Filename omits the extension.
            </p>
            <p>
              Each OK updates the Before / After preview only. Operations run in order; Undo and
              Reset change the draft. Review every page and resolve errors before Save.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Add #:</strong> Appends without a separator,
              e.g. SRC000, SRC001. Choose a start and fixed-width format 0, 00, 000 or 0000. The initial
              library sort order determines numbering; overflowing the format blocks Save.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Filename:</strong> Save renames original
              library files, preserving extensions, split suffixes, IDs and Popularity. Enter the
              stem without .wav/.bwf or split suffixes. Name collisions block Save.
            </p>
            <p>
              Save writes the originals; it is not a preview. Stop ends a batch between logical
              sounds. Completed sounds remain saved after Stop or a later failure.
            </p>
          </div>
        </div>

        <div
          id="help-card-libraries"
          class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2"
        >
          <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
            <FolderOpen size={14} class="text-[var(--accent-color)] shrink-0" />
            <span>Libraries &amp; Workspace</span>
          </div>
          <div class="flex flex-col gap-2 text-md text-[var(--text-muted)]">
            <p>
              File → Close Library returns to Browse Local Libraries, where you can add, open or
              remove a library. Offline catalogs stay searchable; listening, editing and Spot require
              available source media. Reconnect source… links an open catalog to its media folder.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Reindex Library:</strong> Adds new files
              and refreshes changed metadata while retaining existing records and Popularity.
              Prepare All Waveforms builds compact persistent overviews; zoom detail loads on demand.
            </p>
            <p>
              <strong class="text-[var(--text-main)]">Remove:</strong> Requires confirmation.
              The unchecked catalog-deletion option keeps the database. Checking it permanently
              removes the catalog and its Popularity. Audio files are never deleted by this action.
            </p>
            <p>
              On macOS, drag the blank space in the top toolbar to move the window. Native window
              controls share that row. Quick Help is beside Auto-play at the bottom right.
            </p>
            <p>
              Internet searches Openverse and Wikimedia Commons. File → Settings &amp; MCP… controls
              the optional local MCP integration; it is disabled by default.
            </p>
          </div>
        </div>
      </div>
    </Modal>
  )
}
