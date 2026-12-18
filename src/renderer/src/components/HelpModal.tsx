import { createEffect, createSignal, For, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import AboutPanel from './AboutPanel'
import { Modal } from './ui/Modal'
import { Button } from './ui/Button'
import { Kbd } from './ui/Kbd'
import { audioControlColors, ClapTextSearchIcon, EarProtectionIcon, ExportAsRegionIcon, SpectralIcon, SumToMonoIcon } from './AudioControlIcons'
import { Volume2Icon, ZapIcon } from './icons'
import { APP_NAME, APP_VERSION } from '../../../shared/appInfo'
import {
  HelpCircle,
  Keyboard,
  MousePointer,
  FileAudio,
  Search,
  FolderOpen,
  Pencil,
  Globe,
  Fingerprint,
  Gauge,
  Shuffle,
  ClipboardCopy,
  Infinity as InfinityIcon
} from 'lucide-solid'

const topics = [
  { id: 'keyboard', label: 'Keyboard shortcuts' },
  { id: 'selection', label: 'Selection & columns' },
  { id: 'search', label: 'Search & macros' },
  { id: 'waveform', label: 'Waveform & Spectral' },
  { id: 'fx', label: 'FX · PHAT & VERB' },
  { id: 'protools', label: 'Pro Tools spotting' },
  { id: 'metadata', label: 'Metadata editing' },
  { id: 'libraries', label: 'Libraries & Settings' },
  { id: 'similarity', label: 'Find Similar' },
  { id: 'internet', label: 'Internet & Freesound' },
  { id: 'about', label: 'About' }
] as const

type HelpTopic = (typeof topics)[number]['id']

export default function HelpModal(props: { isOpen: boolean; onClose: () => void }): JSX.Element {
  const [topic, setTopic] = createSignal<HelpTopic>('keyboard')
  let content: HTMLDivElement | undefined
  createEffect(() => {
    if (props.isOpen) setTopic('keyboard')
  })
  function selectTopic(value: HelpTopic): void {
    setTopic(value)
    if (content) content.scrollTop = 0
  }
  return (
    <Modal
      id="help-modal"
      isOpen={props.isOpen}
      onClose={props.onClose}
      title={`${APP_NAME} ${APP_VERSION} · Help`}
      icon={<HelpCircle size={15} />}
      width="940px"
      bodyClass="p-0! overflow-hidden!"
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
      <div class="flex h-[min(640px,70vh)] min-h-0 text-md">
        <nav
          aria-label="Help topics"
          class="flex min-h-0 w-48 shrink-0 flex-col border-r border-[var(--border-color)] p-3"
        >
          <div class="min-h-0 flex-1 overflow-y-auto dcc-scroll">
            <For each={topics.filter((item) => item.id !== 'about')}>
              {(item) => (
                <button
                  id={`help-topic-${item.id}`}
                  type="button"
                  aria-current={topic() === item.id ? 'page' : undefined}
                  class="mb-1 w-full rounded-[3px] px-2 py-2 text-left text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-white"
                  classList={{
                    'bg-[var(--bg-surface-active)] text-white!': topic() === item.id
                  }}
                  onClick={() => selectTopic(item.id)}
                >
                  {item.label}
                </button>
              )}
            </For>
          </div>
          <button
            id="help-topic-about"
            type="button"
            aria-current={topic() === 'about' ? 'page' : undefined}
            class="mt-3 w-full shrink-0 rounded-[3px] border-t border-[var(--border-color)] px-2 py-2 text-left text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-white"
            classList={{ 'bg-[var(--bg-surface-active)] text-white!': topic() === 'about' }}
            onClick={() => selectTopic('about')}
          >
            About
          </button>
        </nav>
        <div
          id="help-topic-content"
          ref={content}
          role="region"
          aria-label={topics.find((item) => item.id === topic())!.label}
          class="min-w-0 flex-1 overflow-y-auto p-4 dcc-scroll"
        >
          <Show when={topic() === 'keyboard'}>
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
                Use these shortcuts in Local with a library open. Playback, selection and
                single-letter shortcuts leave text-entry shortcuts available inside text fields.
                Space toggles playback in Local and Internet, including after using Volume or
                Varispeed. It leaves typing in search and other text fields unchanged.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Rows become dimmer after audio playback starts, even for a partial listen or
                Auto-play. The mark stays through searches and window reopening, then clears when
                the application restarts. Selected rows remain identifiable; confirmed Pro Tools
                Spots retain their bold text.
              </p>

              <div class="flex flex-col gap-1.5 mt-1 font-mono text-md [&>div]:flex-wrap [&>div]:gap-2">
                <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
                  <span class="text-[var(--text-main)]">Play / Pause</span>
                  <Kbd>Space</Kbd>
                </div>
                <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
                  <span class="text-[var(--text-main)]">Prepare & Spot</span>
                  <span>
                    <Kbd>⌘B</Kbd> / <Kbd>Ctrl+B</Kbd>
                  </span>
                </div>
                <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
                  <span class="text-[var(--text-main)]">Add / Replace Sync Point</span>
                  <Kbd>⌘,</Kbd>
                </div>
                <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
                  <span class="text-[var(--text-main)]">Run Assigned Macro</span>
                  <span>
                    <Kbd>⌘1–⌘0</Kbd> / <Kbd>Ctrl+1–Ctrl+0</Kbd>
                  </span>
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
                  Home / End reaches the first / last matching sound, including pages not yet
                  loaded.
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
                  F works outside text fields. ⌘F / Ctrl+F also works while typing, within{' '}
                  {APP_NAME}.
                </p>
                <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
                  <span class="text-[var(--text-main)]">Open Library</span>
                  <div class="flex gap-1">
                    <Kbd>⌘O</Kbd> / <Kbd>Ctrl+O</Kbd>
                  </div>
                </div>
                <div class="flex items-center justify-between py-0.5 border-b border-[var(--border-color)]/50">
                  <span class="text-[var(--text-main)]">Edit Metadata</span>
                  <span>
                    <Kbd>⌘I</Kbd> / <Kbd>Ctrl+I</Kbd>
                  </span>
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
                  <span>
                    <Kbd>?</Kbd> / <Kbd>F1</Kbd>
                  </span>
                </div>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'selection'}>
            {/* Card 2: Multi-Selection & Range Select */}
            <div class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2">
              <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
                <MousePointer size={14} class="text-[var(--accent-color)] shrink-0" />
                <span>Multi-Select & Range Selection</span>
              </div>
              <p class="text-md text-[var(--text-muted)]">
                Successfully spotted sounds use bold, brighter text and a faint background until{' '}
                {APP_NAME} restarts. Popularity counts confirmed Spots and survives restarts and
                rescans.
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
                  <strong class="text-[var(--text-main)]">Click:</strong> Browse a sound (auto-plays
                  if enabled, without an active waveform region).
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Double-Click:</strong> Play an available
                  sound, even with Auto-play off.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Shift + Click:</strong> Selects a
                  contiguous range of sounds.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Ctrl / Cmd + Click:</strong> Toggles
                  individual sounds in/out of selection.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">⌘A / Ctrl+A:</strong> In the Local or
                  Internet search field, selects all search text. Outside text fields, selects every
                  matching result, including unloaded pages. Esc stops an ongoing result selection.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Columns:</strong> Click a header to sort;
                  its triangle shows direction. Drag a boundary to resize, or double-click it to fit
                  the longest loaded result. Duration uses mm:ss; Channel is the source channel
                  count.
                </div>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'waveform'}>
            <section id="help-waveform" aria-labelledby="help-waveform-title" class="flex flex-col gap-3">
              <h2 id="help-waveform-title" class="font-bold text-md text-[var(--text-main)]">
                Waveform &amp; Spectral
              </h2>
              <p class="text-md text-[var(--text-muted)]">
                <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><SpectralIcon active />Spectral:</strong>{' '}
                The icon left of Auto-play overlays one global source
                spectrogram across the waveform lanes. The logarithmic range is 40 Hz–16 kHz,
                limited by the source sample rate. Bass is red; treble is dark blue, through orange,
                yellow, green and cyan. Dominant bands are more opaque and highlighted; weaker
                frequencies fade. This is a visual reference, independent of listening gain and
                processing. You can still select a region and adjust vertical zoom.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Display sensitivity uses A-weighting to reduce bass dominance and expose audible
                midrange and treble detail. Blue is brightened for readability. This approximates
                frequency sensitivity; it is not a calibrated loudness meter or a model of an
                individual listener's hearing.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Spectral defaults to on until you save a choice; its last state is restored. The selected sound is analysed on demand; waveforms remain
                usable while it loads. Results use at most 100 MiB of total disk cache, with old
                entries removed automatically. Playback and Pro Tools transfers take priority. No
                library reindex is needed.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Click the waveform to seek; Auto-play starts playback at the clicked position when
                enabled. Dragging a region pauses playback and leaves the playhead at its beginning.
                Releasing the selection never restarts playback, regardless of AutoPlay or Loop
                Playback. Press Play or Space to audition the selection. Multiple sounds selected
                do not autoplay.
              </p>

              <div class="flex flex-col gap-1 text-md text-[var(--text-muted)] mt-1">
                <div>
                  <strong class="text-[var(--text-main)]">Click to Seek:</strong> Click anywhere on
                  the waveform to seek immediately.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Drag Selection:</strong> Drag across audio
                  to select a region.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Waveforms:</strong> Up to eight channels
                  are displayed separately across the whole sound. Drag the dock's top divider to
                  adjust its height. Selecting a region shows its source duration to the right of
                  Varispeed, in mm:ss:ms, alongside its In/Out times and copy button.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Vertical zoom:</strong> The left slider
                  adds up to 48 dB of display gain. Normalization and this slider change the drawing
                  only. Option-click or double-click resets the slider.
                </div>
                <div>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><span aria-hidden="true"><Volume2Icon size={16} /></span>Volume:</strong> 0–200%, default 100%.
                  Option-click or double-click resets to 100% and unmutes. Preview volume is not
                  exported.
                </div>
                <div>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><EarProtectionIcon active />Ear Protection:</strong> The ear before
                  volume is gray OFF and uses a vertical red–orange–yellow gradient ON,
                  with the same charcoal button background. It remembers the last choice,
                  starting OFF on a new profile. A stable, frequency-sensitive listening level and
                  a 5 ms lookahead limiter reduce loud surprises after the volume control. The
                  learned attenuation stays with this sound across pauses, seeks and digital gaps,
                  rather than rising between events. A new sound starts a fresh reference. Quiet
                  roomtones are never automatically amplified; monitoring channels share the same
                  gain. Hover help explains the function without numerical readouts. It does not change source files,
                  exports or Pro Tools media. Playback stops if enabled protection cannot run;
                  turn it off explicitly to listen without it. Actual acoustic level still depends
                  on the audio interface, speakers or headphones.
                </div>
                <div>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><Gauge size={20} stroke-width={1.8} aria-hidden="true" />Varispeed:</strong> −99% to +200% (0.01× to 3× normal speed), default
                  0%. Click the gauge to switch to Time Compress/Expand, which preserves pitch.
                  Click its horizontal arrows to return to Varispeed, where pitch follows speed.
                  Both modes apply live and to transferred audio; the mode is remembered after restart.
                  Option-click resets speed to 0%; a new search also resets it. Both sliders shorten
                  when needed to fit selection times. Extreme stretching can introduce audible artifacts.
                </div>
                <div>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><span style={{ color: audioControlColors.mono }} aria-hidden="true"><SumToMonoIcon /></span>Sum to Mono:</strong> Average all source
                  channels with 1/N gain, including LFE. Applies to listening and transferred audio.
                  Its downward-merge icon turns jade green when enabled. It and Export as Region
                  are on the bottom row, left of Spectral, AutoPlay and Loop Playback.
                </div>
                <div>
                  <strong class="text-[var(--text-main)]">Initial silence:</strong> Starting from
                  the beginning skips digital silence automatically. Quiet sounds, internal pauses
                  and explicit seeks are preserved.
                </div>
                <div>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><span aria-hidden="true"><ZapIcon size={16} style={{ color: audioControlColors.autoPlay }} /></span>AutoPlay &amp; <InfinityIcon size={16} style={{ color: audioControlColors.loop }} aria-hidden="true" />Loop Playback:</strong> The
                  lightning icon is yellow when AutoPlay is on. The infinity icon is blue when Loop
                  Playback is on; both are gray when off. Spectral, AutoPlay and Loop Playback restore
                  their last ON/OFF states after restarting SS; a new profile starts with all three
                  on. Loop Playback repeats the selected region, or the whole sound without a selection. Turn it off
                  to play the selection or sound once, then stop. It affects listening only.
                </div>
              </div>
            </section>
          </Show>
          <Show when={topic() === 'search'}>
            <div
              id="help-card-search"
              class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-2"
            >
              <div class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
                <Search size={14} class="text-[var(--accent-color)] shrink-0" />
                <span>Library Search Syntax</span>
              </div>
              <p class="text-md text-[var(--text-muted)]">
                These Boolean rules apply to normal metadata search. The sound-bubble button
                enables CLAP Text Search for natural-language descriptions, explained under Find Similar.
              </p>
              <code class="block whitespace-pre-wrap break-words text-sm text-[var(--text-main)]">
                {'(outdoor*, exterior, exterieur*, "ext") passby'}
              </code>
              <p class="text-md text-[var(--text-muted)]">
                Search Description, Category, Library, Source, filenames and folders. Case and
                accents are ignored. All / Mono / Stereo / Poly filters channels; Poly means three
                or more.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><Shuffle size={22} stroke-width={2} aria-hidden="true" />Randomizer:</strong>{' '}
                Shuffles all matching results, overriding column sorting. It starts
                off at launch. Each new search, Enter or macro reshuffles; pages retain that
                search's order. Turn it off to restore column sorting. Automatic macros still spot
                the most popular result while shuffle is on.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Commas or OR match alternatives. Spaces or AND require both terms. Parentheses group
                alternatives.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Unquoted words match word beginnings. A trailing * also marks a prefix. Quotes match
                exact words or consecutive words: "ext" excludes "exterior"; "pass by" keeps that
                word order.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                wind NOT rain and wind -rain exclude rain. Use NOT or minus after a positive term or
                group.
              </p>
              <code class="block whitespace-pre-wrap break-words text-sm text-[var(--text-main)]">
                {'roomtone -(light hum)\nroomtone -"light hum"'}
              </code>
              <p class="text-md text-[var(--text-muted)]">
                -(light hum) excludes results containing both words in any order. -"light hum"
                excludes that consecutive phrase. Chained exclusions each remove matches from the
                positive query.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                Complete open quotes or parentheses before searching. Four characters start
                automatic search; Enter also searches shorter text. F focuses search outside text
                fields; ⌘F / Ctrl+F also works while typing, in Local or Internet, outside dialogs.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                The arrow after the magnifier opens the 50 most recent distinct metadata, CLAP text and Similarity
                searches, newest first, saved across restarts. Metadata entries search immediately with
                current filters, including short queries. Entries marked Similar recall the reference
                sound and its original library, then run Find Similar again. The reference must still
                be available and analyzed. History remains accessible in Similarity view. Arrow keys,
                Home/End and Enter navigate; Escape closes the menu. Recalling history never triggers
                automatic Spot or restores a macro's Clip Gain. Entries prefixed CLAP restore the
                description's audio-search mode and library.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                <strong class="text-[var(--text-main)]">Search macros:</strong> New Macro, beside
                the channel filters, saves a name and Search Term. Clicking a saved macro replaces
                the search and runs it immediately, including shorter queries. Right-click a macro
                to add or edit one. The editor contains ten preset swatches matching the interface;
                Save applies the chosen color. Cancel discards edits; Delete requires confirmation.
                Names, queries and colors persist across restarts. Assign an optional Shortcut,
                ⌘1–⌘0 (Ctrl on Windows/Linux), to run it from the keyboard. Each key is reserved to
                one macro and appears in a softly tinted square after its name. A matching downward
                arrow marks automatic Spot macros; the underline retains the chosen color. Names
                remain neutral for readability. Assignments persist; choose None
                to release a key. Shortcuts work while typing in Local search and are inactive in
                dialogs, context menus, Internet or during a transfer. Drag macro buttons to change
                their order; the insertion marker shows where they will land. Hold near a strip edge
                to scroll. The order persists across restarts, and shortcuts stay with their macros.
                Right-click Move Left / Move Right also changes the order without running a macro.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                <strong class="text-[var(--text-main)]">Macro Clip Gain:</strong> Between Search
                Term and Color, save a gain from −144 to +36 dB (default 0 dB). It is rendered into
                automatic and subsequent manual Pro Tools sends. The active gain appears beside
                Prepare &amp; Spot; typing or manually submitting a search resets it. Listening
                volume remains independent. Smart Transfer reuses the same verified
                source/processing/gain and assigns a different UID for a different gain. Positive
                gain can clip.
              </p>
              <p class="text-md text-[var(--text-muted)]">
                <strong class="text-[var(--text-main)]">
                  Automatically Spot Most Popular Result:
                </strong>{' '}
                Off by default for each macro. When enabled, it ranks all matches by Popularity and
                sends the highest-ranked sound through Prepare &amp; Spot. Optional In / Out fields
                save a source region in mm:ss:ms (three millisecond digits); leave both empty for
                the whole sound. The clipboard icon <ClipboardCopy size={12} class="inline-block align-middle" aria-hidden="true" /> beside a waveform selection copies both bounds.
                Paste In/Out in the macro editor, or paste the pair into either field, fills both at
                once. Out must be after In and fit the file. Current filters, Sum to Mono and FX apply. VERB overrides Export
                as Region. Speed resets to 0%. Equal counters use filename order. Empty
                searches, unavailable top results or changed targets do not send audio.
              </p>
            </div>
          </Show>
          <Show when={topic() === 'fx'}>
            <div id="help-card-fx" class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-3 text-[var(--text-muted)]">
              <h3 class="font-bold text-[var(--text-main)]">FX · PHAT &amp; VERB</h3>
              <p>Play a sound in Local or Internet. Click PHAT or VERB in the center of the bottom bar
                to hear the change. Click again to bypass. Prepare &amp; Spot renders the active effects
                into a new WAV and leaves your original untouched.</p>
              <p><strong class="text-[var(--text-main)]">PHAT</strong> adds weight and brightness
                with compression and saturation. When both effects are on, PHAT feeds VERB.</p>
              <p><strong class="text-[var(--text-main)]">VERB</strong> adds reverb. Use the arrow
                beside VERB to choose a space. Choosing a preset alone leaves the switch unchanged.
                Each preset has a fixed mix.</p>
              <ul class="list-disc pl-5 space-y-1">
                <li><strong>SMALL</strong> adds a short room sound to close details.</li>
                <li><strong>MED</strong> simulates a narrow corridor with early reflections from hard walls.</li>
                <li><strong>LONG</strong> adds a long hall decay for whooshes and transitions.</li>
              </ul>
              <p>Mono stays mono. Stereo keeps separate left and right reflections unless you use Sum to Mono.</p>
              <p><strong class="text-[var(--text-main)]">Spotting a selection</strong> with VERB includes
                its decay without playing the following source audio. Export as Region is unavailable
                while VERB is on. Turn VERB off for editable source handles. Use a Pro Tools point
                cursor to let the full tail play beyond the end of the sound.</p>
              <p>The FX badge is gray when off, blue for PHAT, copper for VERB and striped for both.
                Both effects start off when you launch the app. The last space is remembered.</p>
            </div>
          </Show>
          <Show when={topic() === 'protools'}>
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
                  Open and save a Pro Tools session, stop transport, enable Link Track and Edit
                  Selection and Link Timeline and Edit Selection, then select one audio track and an
                  edit cursor or time selection. The top-right label shows the session folder /
                  session name.
                </p>
                <p>
                  Select one available sound or waveform region, then use Prepare &amp; Spot or ⌘B /
                  Ctrl+B. Allow macOS Automation if prompted. Audio matches the session sample rate
                  and bit depth and is stored directly in its Audio Files folder.
                </p>
                <p>
                  On macOS, Prepare &amp; Spot remains visible in Local, Find Similar and Internet.
                  The current Pro Tools target is checked when you send. If Pro Tools or its helper
                  is unavailable, the error is shown and you can retry after fixing the connection;
                  a failed startup check cannot hide the button. Select available audio to enable it.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Multiple Local sounds:</strong> Select
                  several results and use the same button or shortcut to place complete sounds
                  consecutively on the same track, in current result order (including Shuffle). The
                  sequence starts at the cursor or selection start. The Pro Tools selection end and
                  the focused waveform region do not trim a multiple-sound send. Current processing
                  applies to each item; channel stacks stay together before advancing to the next
                  sound.
                </p>
                <p>
                  Sequence progress shows the current sound. Cancel stops preparation between
                  handoffs; already confirmed clips remain. An error or an unexpected Pro Tools
                  target change stops the remaining items and reports the confirmed count. Check
                  uncertain placements before sending the remaining selection. Each confirmed sound
                  increments Popularity once.
                </p>
                <p>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><ExportAsRegionIcon active />Export as Region:</strong> On by default. VERB temporarily disables this control to render the decay after your selection.
                  The violet filled-clip icon shows waveform handles extending beyond the region;
                  OFF shows only the short gray waveform. Hover for an explanation.
                  Retains full processed media and editable handles. Turn it off to export only the
                  SS selection as a separate WAV. A different selection has a different media
                  identity; repeating an identical selection and processing can reuse it. No SS
                  selection sends the full sound.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Fill for one sound:</strong> A Pro Tools
                  time selection limits the placed region. A shorter sound stops at its own end,
                  without repetition or padding. With VERB off, Export as Region keeps handles beyond the visible
                  region.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Sync Point:</strong> In Local or Find
                  Similar, Add Sync Point saves the current library playhead for that sound,
                  including during AutoPlay. The green marker remains after restarting. Click
                  Add again or press ⌘, to replace it; the adjacent × removes it. Right-click
                  selected library rows and choose Clear Sync Point to clear one or several
                  saved points without changing audio files. A single-sound Spot
                  shifts the clip start so this point lands on the Pro Tools cursor. Varispeed
                  and SS region bounds are accounted for. A Pro Tools time selection always
                  takes priority and retains fill behavior. Multiple-sound sequences ignore
                  individual Sync Points. This changes placement only, preserving Smart Transfer
                  media identity; it does not create a native Pro Tools Sync Point marker. Keep
                  the point inside the SS region and the resulting start at or after timeline zero.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Channels:</strong> Matching multichannel
                  tracks receive interleaved media. A mono track receives stereo as .L then .R, or
                  poly as numbered channels, stacked at the same position. Sum to Mono sends one
                  averaged WAV to a mono track. Identified 5.0 sounds can also be sent to a 5.1
                  track: SS inserts a silent LFE while retaining L/R/C/Ls/Rs routing and levels.
                  This adaptation does not modify the source.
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
                  Generated names use Description_Category_Library_Source, up to 150 characters
                  including ID, processing/channel suffixes and extension. Truncation prioritizes
                  Source, Description, Library, then Category. Settings → Pro Tools → Simplify
                  filenames when spotting optionally replaces accents with plain letters and
                  symbols with underscores. It remembers the choice, starts off and applies to
                  Local, Internet, macros and multiple selections. Source names and metadata stay
                  unchanged; media UIDs and verified Smart Transfer remain stable.
                </p>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'metadata'}>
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
                  Use ⌘I / Ctrl+I, or right-click and choose Edit Metadata… for one sound or Batch
                  Edit Metadata… for multiple sounds. Edit Description, Category, Library and Source
                  in WAV/BWF files, including split members.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Single sound:</strong> Cancel discards the
                  draft; Save writes the original file metadata. Description is limited to 256 UTF-8
                  bytes. Audio samples are preserved and the index refreshes after saving.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Batch tools:</strong> Set, Append/Prepend,
                  field Copy, Add # and Remove characters from the beginning/end. Fields include
                  Filename; copying from Filename omits the extension.
                </p>
                <p>
                  Each OK updates the Before / After preview only. Operations run in order; Undo and
                  Reset change the draft. Review every page and resolve errors before Save.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Add #:</strong> Appends without a
                  separator, e.g. SRC000, SRC001. Choose a start and fixed-width format 0, 00, 000
                  or 0000. The initial library sort order determines numbering; overflowing the
                  format blocks Save.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Filename:</strong> Save renames original
                  library files, preserving extensions, split suffixes, IDs and Popularity. Enter
                  the stem without .wav/.bwf or split suffixes. Name collisions block Save.
                </p>
                <p>
                  Save writes the originals; it is not a preview. Stop ends a batch between logical
                  sounds. Completed sounds remain saved after Stop or a later failure.
                </p>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'libraries'}>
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
                  Click the library name in the bottom bar to browse Local Libraries without closing
                  the active catalog. Click Local to return to its results.
                </p>
                <p>
                  The X beside the current library name closes it and returns to Browse Local Libraries, where you can add, open or
                  remove a library. Offline catalogs stay searchable; listening, editing and Spot
                  require available source media.
                </p>
                <p>
                  If a mounted drive still appears offline, click Reconnect… beside the existing library
                  and choose its original soundbank folder. Check the folder before confirming. Open the
                  same catalog to keep its Sync Points. Matching saved signatures can be reused after
                  a remount. Check Settings → Similarity Engine before starting another scan.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Settings → Update Library:</strong>{' '}
                  Discovers audio, then reads new or changed metadata. Shows the current
                  folder/file, discovered total, checked, added, updated, unchanged, remaining and
                  errors. Counts include physical split files. Stop saves completed work; Resume
                  restores folder/file queues after a restart, revisiting only the unfinished
                  directory or uncommitted batch. Settings can close while updating. A finished pass
                  offers another update for later additions. IDs, Popularity and manual categories
                  are retained. Only an error-free completed pass marks absent audio unavailable.
                  Stop the update before editing metadata or sending audio to Pro Tools.
                  Current catalog totals show physical files and grouped sounds separately: stereo
                  split is 2 files / 1 sound, and 5.1 split is 6 files / 1 sound. Unavailable entries
                  are identified separately. These totals refresh after updates and duplicate
                  cleanup. Pass progress is historical and includes failed attempts, so additions
                  or removals can make it differ from the current totals. Waveforms, Similarity and
                  Duplicate Finder count grouped sounds in their progress.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Settings → Waveforms:</strong> Prepare
                  compact persistent overviews with the current filename, checked/total, generated,
                  reused, remaining and failed counts. Stop retains completed work; Resume continues
                  after the last completed file, even after restarting. Update waveforms starts a
                  fresh pass for new or changed indexed files and retries failures, reusing valid
                  caches. Preparation continues with Settings closed and yields to listening and
                  Spot. Changing or reindexing the library stops it safely.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Settings → Duplicate Finder:</strong>{' '}
                  Scans complete decoded audio, independently of metadata or encoding. Matching
                  requires the same sample rate, channel count, channel order and every sample.
                  Split sets count as one sound. Stop/Resume preserves completed comparisons;
                  subsequent scans reuse unchanged files. A compact table compares metadata and
                  paths, with 20, 50 or 100 groups per page and direct page navigation. Expand a
                  group to load further copies; initially only 50 groups with two copies each are
                  loaded (at most 100 files). Browsing remains available during date preparation.
                  Expand a
                  filename to inspect complete metadata and split-channel paths. On opening, extra
                  copies across every group are selected, keeping the newest file modification date
                  unchecked. Split sets use their latest modified channel; equal dates use stable
                  filename/ID order. Groups with unreadable dates stay unchecked. Date preparation
                  uses source-versioned cached dates across launches, shows progress and can be
                  stopped; an older cache fills missing dates once. It never moves files. Reset to newest rereads
                  dates and reapplies defaults. You can change the checkboxes manually. The Select
                  extras actions check only displayed copies in a group or page,
                  keeping the first unchecked displayed copy of each group and preserving existing
                  choices. Selections remain across pages; Clear page and Clear selection undo them.
                  Large groups load further copies on demand. Review the copies to discard; at least
                  one complete copy per group must remain. The red Trash button requires native
                  confirmation, rechecks complete audio and retained files, then uses macOS Trash.
                  Send next 100 selected processes a bounded batch; Send all selected processes the
                  entire selection. Immediate busy feedback, elapsed time and per-stage counters
                  cover waiting, preparation, confirmation, rechecking, verification and moves.
                  Cancel stops before another sound; a split set already moving finishes together.
                  Only moved sounds leave the selection, so remaining work is retained.
                  There is no permanent-delete fallback. Library, current waveform caches and
                  similarity records are reconciled after moves. A failed split move leaves its
                  remaining members unavailable; restore moved channels from Trash and Update
                  Library to repair that set. Up to 100,000 sounds can be moved per operation.
                  Interrupted index cleanup resumes when reopening the library; this recovery never
                  moves audio. Closing SS cancels verification or confirmation, finishes a split
                  set already being moved, and stops before the next sound.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Remove:</strong> Requires confirmation.
                  The unchecked catalog-deletion option keeps the database. Checking it permanently
                  removes the catalog, its Popularity, saved Similarity signatures and prepared
                  search cache, and its duplicate-comparison cache. Audio files are never deleted
                  by this action.
                </p>
                <p>
                  On macOS, drag the blank space in the top toolbar to move the window. Native
                  window controls share that row. Quick Help is at the bottom right, after the
                  playback toggles.
                </p>
                <p>
                  The macOS menu bar keeps only Slip Sound PT. Use ⌘Q to quit, including with no
                  window open. Standard editing and window shortcuts remain available. Library
                  actions use the library button and its X at the bottom left. Settings is between
                  Loop Playback and Quick Help at the bottom right, including without an open library. ⌘V pastes into the
                  focused field, including Keyboard Maestro's Insert Text by Pasting.
                </p>
                <p>
                  Find Similar, CLAP Text Search, Randomizer, Sum to Mono, Export as Region, Spectral, AutoPlay and
                  Loop Playback show hover or keyboard-focus explanations after 500 ms. Moving away,
                  clicking or pressing Escape dismisses them. Find Similar also explains why an
                  unprocessed or changed sound is unavailable.
                </p>
                <p>
                  Settings → External Integrations contains MCP Server for compatible external
                  assistants and tools. The server is temporarily disabled in this build.
                </p>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'similarity'}>
            <div
              id="help-card-similarity"
              class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-3"
            >
              <h2 class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
                <Fingerprint size={14} class="text-[var(--accent-color)] shrink-0" />
                <span>Similarity Engine &amp; Find Similar</span>
              </h2>
              <div class="flex flex-col gap-3 text-md text-[var(--text-muted)]">
                <p>
                  CLAP is a pretrained audio model. SS analyzes one excerpt for sounds up to 10
                  seconds and three 10-second excerpts (beginning, middle and end) for longer
                  sounds. Each sound gets one saved 512-value signature. Only audio is used;
                  Description, Category, Library and Source do not affect similarity.
                </p>
                <p>
                  For multichannel audio, the strongest channel in each excerpt is analyzed. Short
                  events outside those excerpts, or content on other channels, may be missed.
                  Similarity ranks learned acoustic resemblance rather than verifying that media
                  files are identical.
                </p>
                <p>
                  Settings → Similarity Engine offers the local 34 MB model download and Scan
                  entire library. Both start only when requested. Find Similar is available
                  automatically for a selected sound with a current saved analysis. Closing Settings
                  lets scanning continue in the background. Pause scan or quit to retain the last
                  completed file; Resume scan continues there after restart without repeating the
                  completed prefix. Foreground audio and Pro Tools temporarily pause analysis and
                  automatically resume it. Switching libraries stops analysis safely; reopen the
                  original library and choose Resume scan to continue. Each library has its own
                  saved progress. Quitting SS waits for active analysis to stop safely. Audio,
                  metadata and the catalog are unchanged.
                </p>
                <p>
                  Opening or refreshing these settings can take time with a large index. An
                  animated indicator, elapsed seconds and the current database/counting stage show
                  that the read is still pending. Known counts remain visible during refresh. No
                  percentage is estimated, and reading settings does not start analysis or download
                  models. You can close Settings while the read finishes. An error stops the
                  indicator and offers Retry loading settings. Reduced-motion preferences are
                  respected; the elapsed timer still updates.
                </p>
                <p>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><Fingerprint size={20} aria-hidden="true" />CLAP Audio Signature:</strong>{' '}
                  In Local, the fingerprint beside the CLAP text-search bubble toggles
                  Find Similar for the selected reference. Right-click one sound and choose Find
                  Similar… for the same search. Within similar results, this uses the clicked sound
                  as a new reference; the fingerprint still returns to your original search.
                  Starting either search requires a current saved analysis for the reference.
                  Hover or focus the fingerprint for the availability reason and scan instructions.
                  Readiness updates as scanning progresses. The fingerprint's active background is
                  yellow. The original reference stays in the first row, followed by up to 100
                  similar sounds. Columns sort the other rows while keeping the original first; the
                  Similarity button restores relevance order. Toggle off or use Command/Control+F to
                  return to the prior normal search.
                  Foreground similarity requests temporarily interrupt and then resume background
                  scanning.
                </p>
                <p>
                  <strong class="text-[var(--text-main)]">Find Similar from Selection…:</strong>{' '}
                  Drag a region in the Local waveform, then right-click the waveform or its result
                  row and choose this option. Only the selected source audio is encoded; speed changes,
                  PHAT, VERB, Clip Gain and Sum to Mono are excluded. Short regions use their complete audio;
                  regions longer than 10 seconds use beginning, middle and end excerpts within
                  In/Out. The local audio model and an analyzed target library are required, but the
                  reference sound itself does not need a saved signature. This temporary query
                  never replaces a whole-file signature. The source stays first, and search history
                  retains the exact In/Out bounds so the region search can be repeated.
                </p>
                <p>
                  <strong class="inline-flex items-center gap-1.5 align-middle text-[var(--text-main)]"><ClapTextSearchIcon />CLAP Text Search:</strong>{' '}
                  The bubble between the fingerprint and Shuffle searches audio from a written
                  description, independently of filenames and metadata. Download the optional
                  129 MB text model in Settings → Similarity Engine; pause an active scan
                  before downloading. Existing audio signatures are reused without a rescan.
                  Click the bubble, describe a sound in English and press Enter. Typing does not
                  launch a search. The active button is yellow; click again to restore normal search.
                  Command/Control+F focuses the description while keeping this mode active.
                  Shuffle and channel filters are unavailable until you leave the mode.
                </p>
                <p>
                  Text search ranks all available sounds with current signatures by CLAP relevance,
                  loading 100 at a time as you scroll. Home/End reaches the first/last result;
                  Select All includes unloaded results. Columns sort the complete set; CLAP ↓
                  restores relevance order. Paging and sorting reuse scores without rerunning the
                  model. There is no pinned reference or automatic 100% row. Its cosine percentage
                  is not a probability. Use the same playback,
                  metadata, Sync Point and single/multiple Prepare &amp; Spot controls on its results.
                  Descriptions are interpreted semantically; English is recommended, exact details
                  and negative phrases are not guaranteed. Audio and descriptions stay local after
                  the model download. Saved CLAP history entries reopen this mode; normal search
                  macros continue to run metadata searches.
                </p>
                <p>
                  New signatures become available to the next search without restarting SS. Run
                  Find Similar again to refresh a result list already on screen. The saved fast-search
                  cache is rebuilt when it is next loaded after signature changes, such as after
                  reopening a library or restarting SS. Later launches reuse that cache; subsequent
                  queries within the same opening reuse RAM. Progress distinguishes preparation,
                  saving and loading.
                </p>
                <p>
                  While Find Similar or CLAP Text Search is active, the bottom bar shows the library's sound count and
                  saved signature count side by side. Matching totals do not guarantee that all
                  audio is unchanged. After completing a pass, Scan entire library checks for new
                  or changed indexed audio and reuses valid signatures. Update Library refreshes
                  the catalog; it does not create Similarity signatures.
                </p>
                <p>
                  Below the Similarity label, the percentage follows the currently selected result
                  relative to the original reference: 100% for the original. It uses the saved CLAP
                  cosine score, displayed from 0–100% with up to one decimal; negative scores show
                  0%. This is an audio similarity score, rather than a probability or a media-identity
                  check. Changing selection or sorting does not reanalyze audio.
                </p>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'internet'}>
            <div
              id="help-card-internet"
              class="bg-black/20 border border-[var(--border-color)] rounded-[3px] p-3 flex flex-col gap-3"
            >
              <h2 class="flex items-center gap-1.5 font-bold text-md text-[var(--text-main)]">
                <Globe size={14} class="text-[var(--accent-color)] shrink-0" />
                <span>Internet Sources &amp; Freesound</span>
              </h2>
              <div class="flex flex-col gap-3 text-md text-[var(--text-muted)]">
                <p>
                  Internet searches Openverse, Wikimedia Commons, Archive.org, NASA and GBIF without
                  API keys. Freesound is added after API key validation in Settings → API
                  Keys → Freesound. The selected source is remembered across restarts; Openverse is
                  used if that source is unavailable. Choose a source or enable Search All Sources,
                  unchecked by default. Select a result to download its audio with progress and
                  Cancel, then use the same waveform, region, speed, FX, mono and Prepare &amp; Spot
                  controls. A local library is not required.
                </p>
                <p>
                  Results load up to 100 per request; More results appends another page when
                  available.
                </p>
                <p>
                  Source pages, creator credits and licenses remain available. CC BY requires
                  attribution; NASA uses its own media terms. MP3 previews are labeled and retain
                  preview quality when converted to WAV. Copy credit or open the source from a
                  result. Transfer records retain attribution. The persistent Internet audio cache
                  has a 1 GiB budget, with 256 MiB per file; it is separate from the 100 MiB
                  spectral cache. It persists across restarts. New downloads remove the least
                  recently used audio when over budget, protecting selected sounds and active
                  transfers. Files have no automatic age-based expiry. Session Audio Files remain
                  independent of this disposable cache.
                </p>
                <p>
                  Settings → API Keys → Freesound guides setup in three steps. Step 1
                  provides URL and Callback URL values to copy and save on Freesound's website; the
                  callback must match exactly, including its final slash. In step 2, enter the
                  Client ID and API key from that same application, then Validate &amp; Save for
                  search and HQ previews. Step 3 connects your account for originals: authorize in
                  the browser, copy its complete final address with code and state into SS, then
                  Finish connection and run a new search. The status distinguishes previews from
                  original files. Saved credentials are encrypted; expiring authorization refreshes
                  automatically. Without the account connection, Freesound uses labeled HQ previews.
                  Disconnect retains the search key;
                  <strong>Remove saved credentials</strong> clears the saved key and account
                  connection. Neither action deletes cached or session audio.
                </p>
              </div>
            </div>
          </Show>
          <Show when={topic() === 'about'}>
            <AboutPanel />
          </Show>
        </div>
      </div>
    </Modal>
  )
}
