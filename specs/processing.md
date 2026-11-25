# Varispeed and audio output

Local Library owns a session-only varispeed ratio. It opens at 1 (0%), ranges from 0.01 (-99%) to 2 (+100%), and resets to 1 with Option + click. The slider is exactly three times the preview-volume slider's width and uses 0.1 percentage-point steps.

## Playback

Web Audio AudioBufferSource changes speed and pitch together, including rates below HTMLMediaElement's supported range. Changing playbackRate updates the running source without restarting it; queued future sources are rescheduled on the audio clock using the native AudioParam Float32 rate. Source-time position is preserved. Audio-thread loops remain active when the window is unfocused.

Audition is lazy and windowed. Selecting a row does not fetch/decode its complete audio. Play obtains a bounded decoder-format probe, then starts with approximately four source seconds. Up to three native sources are scheduled ahead, and only three decoded windows are cached. Short padding around each window keeps resampling boundaries away from audible joins. Source-side accurate seeking skips preceding minutes; PCM float windows preserve every decoded source channel, up to 32, independently of the eight displayed waveform lanes. Window size is additionally bounded by a 128 MiB transport limit.

Short selected loops fit a native AudioBufferSource loop. Longer loops schedule their head ahead at the region boundary. Seeking cancels obsolete requests and starts at the requested source window; an underrun freezes source time while buffering rather than skipping unheard media. Pausing aborts pending metadata/window reads, and changed selections cannot start obsolete autoplay. EOF is measured from decoded data; catalog/probe duration is a display hint rather than a hard stop. Current-row loading is ensured before autoplay even when Solid batches the row-change effect.

Metadata and float PCM windows use the existing local sound-file protocol with matching-origin CORS, local-only FFmpeg inputs, validated time/rate/byte limits and bounded output/error logs. A file-stat version prevents mixing windows across a changed source; this is separate from the full-file SHA-256 checks used for Pro Tools delivery. No preview media are written to disk. Foreground window loading temporarily yields waveform decoder priority. Electron background throttling is disabled to keep ahead scheduling active; playhead painting falls to one update per second while unfocused.

The Play control reports loading and can cancel pending playback. Playback failures are reported once. Cached waveform peaks and visual normalization remain independent of audio buffering, speed and volume. Source files, exports, Pro Tools handles and Popularity are unchanged by audition.

Preview volume defaults to 100%, supports 0–200%, and is never baked into output. Option + click or double-click resets it to 100% and unmutes playback.

## Initial digital silence

Starting audition at an untouched file beginning, including autoplay, skips initial samples that are exactly zero across every source channel. Gain, varispeed and mono summing do not affect detection. No amplitude threshold is applied, so quiet attacks are retained, including sound present only beyond the eight displayed lanes. Later pauses remain part of normal playback. Explicit waveform seeks, selected regions and pause/resume keep their positions. Replay from EOF can reuse the detected start.

The player first inspects the PCM window it already requested. If that window is silent and has not reached EOF, one foreground protocol request streams native-rate float PCM from the verified prefix boundary. It stops the decoder at the first nonzero frame rather than issuing one decoder request per silent window. All channels remain discrete. An entirely silent file ends without scheduling audio.

The decoder retains only a stream chunk and partial frame; the renderer retains its existing three-window limit. Onset results are cached for the loaded source and in a bounded 32-entry backend cache keyed by file version and start. Source changes invalidate them. The stream has a 30-second idle timeout, refreshed by audio output, so a progressing long scan is not cut off by an absolute time limit. Loading/Cancel remains active during scanning, and changing file, seeking, selecting a region or pausing aborts stale work without late autoplay.

This changes audition only. Original media, waveform coordinates, region bounds, generated audio and Pro Tools handles are not trimmed or shifted. It requires neither a catalog rescan nor a new FFmpeg build.

## Waveform cache

Persistent overviews contain at most 1024 maxima per displayed channel, encoded as unsigned 8-bit values with one shared floating-point peak scale. Scaling is common to all channels, so very quiet sounds remain visible and relative channel levels are preserved. Max pooling retains short transients. Up to eight channels remain separate; source audio and playback gain are unchanged.

WFP5 uses a 24-byte header and one byte per bucket per channel: at most 2072 bytes for stereo, versus 128024 bytes in the previous full-detail float cache. These are payload sizes; filesystem allocation and metadata add overhead. Existing WFP4 caches are compacted atomically in place when read or encountered by Prepare All Waveforms, without decoding the source audio again. Invalid caches are regenerated, and preparation reports persistent write errors.

Zoom requests up to 16000 fine peaks only for the selected sound. Those peaks are kept in a single main-process memory entry and the current preview, never persisted per library file. Fresh decodes and legacy conversions can reuse the fine peaks immediately; a compact cached overview may require a source decode the first time it is zoomed. The overview remains visible while detail loads, stale replies are ignored, and visual normalization uses the full-file overview so zooming does not change the scale.

Initial preparation still streams the entire source through FFmpeg at its native sample rate to retain transients. The compact format reduces cache storage, cached reads, IPC data and routine display work; it does not remove the first full read of source audio. Prepared overviews remain persistent. The ordinary audition cache keeps its existing 100 MiB startup trimming policy.

## Sum to Mono

The checkbox immediately after the sliders starts disabled. When enabled, all decoded source channels (including LFE and channels beyond the eight displayed lanes) are averaged into one channel. Each channel receives 1/N gain: -6.02 dB for two channels and -18.06 dB for eight. A mono source retains unity gain. Averaging prevents a level increase from adding correlated channels; it preserves natural phase cancellation.

Live preview uses discrete Web Audio channel routing and changes without replacing the running source or changing source-time position. Preview volume remains separate. Export uses FFmpeg pan with normalized coefficients before varispeed. Original source files and waveform data remain unchanged.

Export dialogs and Pro Tools requests snapshot the checkbox state with speed. Mono transfers deliver exactly one file, including for a split-mono profile, and use a mono destination track for direct Spot. The BWF timestamp, destination sample rate and bit depth remain unchanged. MCP exports accept an optional boolean sumToMono. Cache identities and readable filenames distinguish mono renders.

## Exports and Pro Tools

Each action snapshots the current speed. Regions are trimmed in original source coordinates before varispeed. FFmpeg uses asetrate followed by aresample to preserve the requested destination format and channel identities. The integer sample rate used by FFmpeg also determines expected output frame counts.

Prepare & Spot carries the same explicit varispeed ratio. MCP exports accept an optional varispeed ratio with the same validated range.

Pro Tools transfers preserve source files, session rate/bit depth, interleaved or split-mono channels and requested BWF placement. Verified session media are published without overwriting existing files, with the manifest committed last.

## Pro Tools transfer progress and cancellation

The Spot helper stays alive for the application session, processes requests sequentially and reuses its HTTP/2 connection and PTSL registration. Independent target reads run concurrently. The renderer's immediately preceding server-owned target capture is consumed once (maximum age one second); older or mismatched captures require a fresh lookup. Its session path also supplies Audio Files without an extra session query. Placement still checks the full target before import and again after native automation consent. Only read-only inspection may reconnect and retry once. A failed placement is never replayed; a placement timeout does not terminate its helper or release later requests until that placement responds or exits.

Validated PCM/float WAV headers provide rate, channels, layout and frame bounds without a decoder probe. Logical stereo/5.1 split sources reuse the format and explicit channel order already validated for every member. Compressed formats and other WAVs whose audio bounds cannot be validated within the bounded header read retain FFmpeg probing. Full source/output identity verification remains required on every transfer. Repeated verified ordinary WAVs and complete split sets need neither a probe nor a render process.

The latest transfer writes one small `last-spot-timing.json` in the application data directory, after the critical path. It separates initial target capture, validation, destination lookup, preparation, Pro Tools handoff and foreground activation, in milliseconds; it includes no media names or paths. Initial target time includes helper startup/registration when cold. Handoff includes final target and media checks, native authorization and the Pro Tools response. Actual latency must be measured on the target Mac; processing time and media transfer time depend on the source, disk and session.

Prepare & Spot uses one request-scoped progress overlay. It appears before the initial target lookup, reports the current step, and shows elapsed time. Hashing/copying use measured byte counts; FFmpeg reports output time through its progress pipe. Output duration is computed from verified WAV headers or explicit trim bounds when available; other formats show processed time with an indeterminate bar. Pro Tools operations without a measurable total remain indeterminate. Stage changes clear previous percentages, and channel progress counts confirmed placements only.

Progress events and cancellation are tied to an operation UUID and the initiating renderer. Updates are throttled, stale events are ignored, and late cancellation rejection cannot disguise a real placement as cancelled. The preparation signal reaches fingerprint reads, FFmpeg, validation and publication. FFmpeg must close before temporary outputs are removed. Cancelled pre-publication operations remove incomplete outputs and do not increment Popularity. Cleanup failures remain errors rather than being reported as successful cancellation.

Cancel is disabled once final helper verification and the Pro Tools handoff begin. The helper is not killed at that point, because Pro Tools may already own references or have placed earlier channels. Existing target/session checks, post-consent checks, SHA-256 verification, distinct-reference checks, partial-failure messages and uncertain-placement retry guards remain active. The outer helper timeout includes an allowance for full media verification on slow session disks; individual native/PTSL command timeouts remain bounded.

For full unprocessed WAVs already matching session sample rate, sample type/depth and channel layout, FFmpeg remuxes the audio without decoding/re-encoding. Trimmed media, varispeed, Sum to Mono and channel splitting retain their processing paths. Full source fingerprints before and after preparation, output fingerprints, fsync and verified session publication remain mandatory. Prepare & Spot checks its already-verified output layout without an additional full-file target-validation read. Full source handles are retained.

Waveform overview/detail decoders yield disk priority for the operation. Interrupted waveform jobs wait and resume after success, cancellation or failure rather than being counted as failed preparation. Cached overviews remain usable. No source audio, existing prepared media or already imported Pro Tools media are deleted to cancel preparation.

## Pro Tools selection fill and editable handles

Spot retains the entire processed source WAV. A nonzero Pro Tools time selection limits only the visible clip region, starting at the selection beginning. A shorter source region stops at its available end, without repeat, time stretch, padding or separate clearing of unused selection time. A point cursor places the requested source region without a fill limit.

Spot renders apply varispeed, format conversion and optional Sum to Mono to the full source. A local source-region selection becomes sample-based clip metadata instead of a physical trim, retaining both left and right handles. Region bounds are mapped to the processed sample rate and validated against the full verified media length. Normal trimmed-file exports keep their explicit source-region behavior.

Pro Tools 2024.3 receives a file reference plus separate SRgn Star/Stop region bounds. Modern PTSL imports the full file and creates a region referencing that media before placement. Each stacked channel uses the same visible source bounds and original timeline anchor. The target layout is captured before preparation, so splitting and varispeed run once while preserving the full media length and clip metadata.

Both timeline bounds remain part of the target token and are rechecked after consent/import and between channels. The only accepted automatic cursor transitions are those caused by the preceding visible region. No fill-related FFmpeg trim or cropped fill WAV is created. The native helper must be rebuilt to use source-region starts; actual handle extension requires testing in Pro Tools on the Mac.

## Session media location

Every Pro Tools send uses the open saved session's Audio Files directory. Its path is obtained from Pro Tools, resolved canonically and checked against any linked project and captured target. Audio Files is created if missing only after the saved session file has been verified. A changed session aborts the send rather than using an old project or cache folder. Manual WAV export can still select a destination when no session can be queried.

WAVs are published directly at the Audio Files root, with a stable media UID before the .L/.R or channel suffix. The UID derives from the complete source fingerprint and actual media processing: sample rate/depth, output channel count, varispeed, Sum to Mono, physical trim bounds and any embedded BWF timestamp. It names the processed sound in canonical interleaved form, preserving existing interleaved UIDs. Its interleaved WAV and split .L/.R or _CHnn representations share that base UID, while separate representation caches and full file fingerprints prevent confusing their different channel layouts. Full-handle source-region selections and timeline placement do not change that media identity. The 150-character filename limit still includes the UID, channel suffix and extension. Hidden .slip-sound-* folders hold only separate per-operation transfer manifests (schema 2, with relative paths to the root WAVs and the full media key).

All channels are rendered and verified before exclusive publication. Same-volume hard links avoid another full copy; unsupported filesystems use an exclusive streamed copy. An occupied UID filename is reused only after its WAV format, frame count, channel layout and verified rendered bytes match. A different, inaccessible or symlinked candidate gets a fresh exclusive name. Existing files are never overwritten. A failure rolls back only files created by that publication; reused files are never rollback targets. Preparations are serialized per canonical session folder so a cancelled send cannot remove another send's shared media. The complete manifest is the commit marker before Spot can use the media.

Up to 32 recently verified media descriptors are retained in memory, scoped to their session directory, media recipe and interleaved/split representation. Alternating stereo and mono destination tracks creates each required representation once, then reuses its verified files without rendering again. Different editable regions reuse full media while receiving independent, current clip bounds in their transfer records. Every reuse still fingerprints the complete source and each existing output. Missing or changed cached media triggers safe regeneration from the expected source identity. After restart or cache eviction, the first send renders again to establish trusted expected fingerprints, then can reuse the stable UID file after byte verification. Persistent manifests are never trusted to supply those expectations. Older random-UUID media and split media created under the former layout-dependent UID are retained; they are not automatically renamed or removed.

Legacy Spot references these session WAVs. Modern PTSL uses Add Audio for media already at the root; external helper inputs use Copy Audio with an explicit session destination. Returned media paths must resolve to the current Audio Files root before timeline placement. Session media remain persistent after placement, including partial or uncertain sends.

## Media identity and conservative reference handling

Filename, size, duration and metadata alone never establish media identity. Original sources and each complete rendered WAV receive a full-file SHA-256 fingerprint. Hashing reads bounded chunks and checks the file descriptor and path identity, size, modification time and change time before/after reading. References are checked against the in-memory prepared fingerprint before reuse, after publication and immediately before legacy placement.

A change to the original rendered content invalidates reuse. Unverified existing media are never referenced: preparation creates a verified fresh copy or stops if that also fails.

Pro Tools 2024.3 appends `bext`, `umid`, `minf`, `regn` and `DGDA` chunks to imported WAVs and updates the RIFF file length. It may subsequently rewrite those appended metadata chunks. Smart transfer accepts this observed change only if every byte of the complete original render still matches its trusted SHA-256 after restoring the original container-length field in memory. RIFF and RF64 container lengths and chunk boundaries are validated; appended audio/format chunks, unknown chunks, malformed bounds and conflicting duplicate BWF placement are rejected. No samples, format bytes or original metadata are excluded from the proof.

The cache retains the original clean-render fingerprints across repeated Spots. Each reuse also computes the current complete-file SHA-256, and this current fingerprint is passed to the standalone helper for its unchanged strict handoff check. Manifests record both clean rendered identities and the current published identities for inspection; neither is loaded as trusted expectations from disk. File checks use bounded buffers, preserve cancellation and verify descriptor/path stamps before and after reading. No existing WAV is rewritten to restore its old header or remove Pro Tools metadata.

Modern imports verify every returned session media path and full-file fingerprint before creating/placing the visible region. Wrong content, inaccessible reference paths or unverifiable/reused clip IDs trigger one retry of the current unplaced channel using a fresh exclusive copy. The retry must also pass identity checks; otherwise no placement of that channel occurs. Earlier stacked channels are not replayed. Identical media may remain duplicated by design, and uncertain imports are never cleaned up automatically after Pro Tools may have referenced them.

Fingerprint functions are shared by the application and the packaged standalone helper. Manifests record source and rendered fingerprints for inspection; the trusted expected identities come from the application's prepared transfer, not a filename lookup. No filename-based deduplication search is introduced.

## Spotting multichannel audio onto a mono track

With Sum to Mono disabled, a mono destination automatically receives discrete mono files: `.L.wav` then `.R.wav` for stereo, or `_CH01.wav`, `_CH02.wav`, etc. for polyphonic files, in source-channel order. Each is placed at the same original insertion on the same track, so the last sent channel is on top. Each channel keeps its level; no summing attenuation is applied. Compatible multichannel tracks retain their interleaved transfer.

The captured target determines the channel layout during preparation. Every generated file is verified before sending. One helper transaction captures the session, track and insertion, authorizes once, and checks the target again between sends. It permits only the exact selection/cursor transition caused by the preceding channel. Legacy Spot compensates for a cursor collapsed to the region end through its signed SMSt offset. Modern PTSL uses an explicit track ID and sample position for each channel.

A failure stops the sequence and reports the number of confirmed channels. Once a channel may have been sent, the whole sequence cannot be retried automatically. Source media remain persistent when placement is partial or uncertain. Native-helper compilation and actual overlay behavior need validation in the target Pro Tools session.

## Removed functionality

The Effects window and its rack, EQ, independent pitch, time stretch, reverse, fades, loudness/gain effects, effect presets and their IPC endpoints are removed. The standalone seamless-loop tool, crossfade/encoding helpers and temporary-WAV endpoint are also removed. Old personal preset files remain untouched.

Prepare & Spot is the only library delivery button. Manual Pro Tools and file-export modals, their menu/context actions, Ctrl+E/Ctrl+L shortcuts and dedicated IPC endpoints are removed. Audio rendering, MCP exports and direct Spot retain their shared processing code. View/Select menus and the top autoplay duplicate are removed; the status-bar autoplay control and channel filters remain. Infinite scrolling is always enabled. The volume and varispeed sliders both use an 18rem width. A 7×5px filled triangle marks only the active sort header, points up for ascending/down for descending and remains visible in 20px C/P columns. Accessible sort buttons expose the active state and direction.

## Validation

Tests exercise live rate changes without source replacement, loop/seek/pause behavior, invalid-rate rejection, real FFmpeg pitch and duration, source-coordinate trimming, eight-channel preservation and speed-adjusted BWF/Pro Tools transfers. macOS compilation and real Pro Tools placement still require the target Mac.

## Local Popularity

The column order is Channel, Description, Category, Library, Duration, Popularity, Source, Filename. Category is read-only plain text. Category editors, context-menu actions, undo history and MCP category-write tools are removed; existing catalog values and migration support are retained. Popularity is a right-aligned integer with numeric sorting; its default sort direction is descending. Existing saved widths are retained when the new column is inserted.

Popularity belongs to each cached catalog sound record, starts at zero and is never written into the source audio metadata. One complete confirmed Spot increments it once, including a multichannel stack and an identity-verification copy retry. Preparation, export, drag, permission denial, partial placement and uncertain outcomes do not increment it. Reindexing preserves it.

## Search and generated media names

Soundminer-authored WAVs may store Library in ID3 TPE1, Source in TOAL and Category in TCON, after the audio payload. The metadata reader seeks directly to bounded RIFF chunks without decoding audio. SMED metawrappers are read with a small MIT-licensed Blowfish dependency; explicit SMED fields take precedence over older public copies. Length, block alignment, XML root and entities are validated. No metadata are written back. Soundminer originator text, a valid legacy SNDM field or an SMED chunk establishes the mapping context; ordinary music artist/album tags are not guessed to be a sound-effects library/source. Without a valid SMED value, explicit iXML USER/ASWG/Steinberg fields and legacy SNDM Library/Category precede Soundminer ID3, then generic RIFF INFO fallback. TPE2/TOWN library aliases supplement TPE1. Production TAKE/TAPE fields are never guessed to be Category/Library. Category text, including commas, is kept verbatim.

The ID3 reader accepts v2.3/v2.4, bounded extended headers, tag/frame unsynchronisation and Latin-1, UTF-8 or UTF-16 text. Chunk/frame boundaries and encodings are validated; compressed/encrypted frames are skipped. Limits are 256 KiB for public metadata chunks, 4 MiB for SMED, 256 ID3 frames and 4096 characters per field. Catalog metadata version 8 causes one refresh of unchanged older files at the next Reindex Library. IDs and Popularity survive; the separate category-guess migration boundary remains version 6, so legitimate cached metadata categories remain visible before rescanning or while offline.

Automatic Local Library queries require four trimmed NFC characters and at least one letter or number. Enter explicitly submits shorter non-empty text. Editing the query invalidates that submission; short text then waits for Enter again. Pagination, counts, sorting, filters and bulk selection retain the submitted query. Empty/punctuation-only queries remain inactive. Query changes invalidate stale responses immediately, pause audition and reset varispeed to ratio 1; sorting and Popularity refreshes preserve the current speed. Description, Category, Library and Source are already part of the catalog's full-text index, alongside filenames and folders.

Autoplay belongs to result browsing. Committing a waveform selection pauses and seeks to its start. Neither region selection nor a paused waveform seek starts playback. Play, Space or explicit double-click can still audition it. Multiselection never starts autoplay.

Every user-visible generated MCP export and Pro Tools WAV shares the metadata display order `Description_Category_Library_Source`. Text is allocated by priority Source, Description, Library, Category. A 12-hex-character ID, processing/channel suffixes and extension all count toward the 150-character limit. Names also respect 255 UTF-8 bytes after macOS decomposition. Invalid path characters are sanitized. Missing fields are omitted, with the original filename stem used when all four are absent. Internal caches and temporary recipe files retain private implementation names. Derived audio inherits original metadata fields; identity-retry copies replace only the fixed-width ID. Originals are never renamed.

Prepare & Spot captures the original catalog row. A separate SQLite connection stays tied to that catalog during the send, even if the active catalog changes. An atomic increment follows successful placement; the finalizer is idempotent and always closes its connection. A counter-storage failure is logged separately and never turns a confirmed audio placement into a failed/retryable Spot. The active table receives the updated value; Popularity-sorted searches refresh to keep pagination consistent.


## Local library management

File → Libraries opens Browse Local Libraries. The Local Libraries list supports adding/opening an existing catalog, browsing it offline, reconnecting its media source and reindexing the active library. The list and search-filter controls replace the saved Projects screen. Project storage APIs, export profiles and session-path binding are removed; Prepare & Spot validates the actual open Pro Tools session and target at send time. Embedded iXML project metadata/search remains supported.

Every removal opens a native confirmation showing the selected media-folder path. Cancel is the default button and the “Also permanently delete the catalog database” checkbox starts unchecked on every request. Cancel never mutates library state. Confirming with the checkbox unchecked hides the entry and preserves its database/Popularity; opening that media folder again recovers it. Confirming with the checkbox checked deletes only the registry-owned UUID SQLite database and its SQLite sidecars under application catalog storage. Audio files and other libraries are never deletion targets. Reopening a deleted catalog requires indexing again and starts Popularity at zero.

Catalog operations serialize removal with opening, reconnecting and indexing. Removal is blocked during Pro Tools transfers and waveform preparation. Active library state is detached, all query workers are awaited and the writer is closed before deletion. Files must be regular catalog files; a busy WAL checkpoint or invalid sidecar prevents deletion. Failures are reported, and a retained active database is reopened when possible.

The top Projects tab, bottom Infinite Scroll/Shortcuts/Drag Exports controls, drag-folder settings, render/staging cache code, external row/region dragging and preparation/ready popups are removed. Old drag-output files are retained because other applications may reference them. Infinite result loading is always enabled, regardless of old toggle preferences. Help remains in the menu. Varispeed’s readout is left-aligned immediately beside its slider.


## Logical split sources

Compatible mono WAV sets with a common stem and complete .L/.R or .L/.R/.C/.LFE/.Ls/.Rs members are indexed as one logical source. Every member must have the same PCM format, bit depth, rate and frame count, compatible BWF timing/reference and Source IDs, and no contradictory split-channel declaration. Files are found by bounded conventional sibling lookups; complete-set validation is cached by all member file stamps. Missing or inconsistent sets remain individual records.

Physical rows, IDs and per-file Popularity are retained. Separate group/member tables hide non-primary rows from search, counts, facets and bulk selection while materializing logical filename/channel/size values on the .L primary. Its existing Popularity becomes the displayed counter and receives one increment per confirmed send. Completed scans reconcile only changed groups in a transaction; interrupted scans retain prior relationships. Group dissolution restores current physical filename, size and channel count. Reconnection rebases group paths with the normal records.

A shared source layer feeds each mono input directly into FFmpeg join, with explicit WAV order L, R, C, LFE, Ls, Rs (5.1 FL/FR/FC/LFE/BL/BR). Playback windows/onset scanning, waveform peaks, exports and Pro Tools use that same ordering. No whole-file interleaved preview cache is created. File-version/peak keys include every member. Transfers hash all complete member files before and after preparation, validate the expected logical channel count, and retain full processed handles. A same-name/same-size change to a non-primary member invalidates its identity.

The Monterey FFmpeg recipe enables join. Update-Spot checks this capability and verifies the vendored archive hashes before rebuilding FFmpeg once when needed. Existing catalog contents need a Reindex Library pass for metadata version 8 and split grouping; future unchanged scans skip metadata reads normally.
