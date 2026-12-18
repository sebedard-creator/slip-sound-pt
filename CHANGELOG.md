# Changelog

## 1.3.0 — 2026-12-18

- Add PHAT compression and saturation followed by VERB convolution to audition and Prepare & Spot. Choose SMALL (room), MED (modeled corridor) or LONG (hall). Preserve mono and stereo layouts. Render a selection with its decay while VERB is active. Smart Transfer distinguishes the effect settings and revised impulses.
- Add an FX topic to Quick Help and document the effect switches, macro sends, source handles and offline recovery.
- Identify external Mac volumes across remounts using volume UUIDs where available. Reconnect from the existing library row. Recover compatible saved similarity signatures by verifying source stamps, including split-channel order.

- Fix TCE cancellation and failed-source cleanup on macOS/POSIX: close abandoned PCM pipes before signalling FFmpeg, escalate unresponsive children to SIGKILL after one second, and wait for actual process closure before removing staged media. Preserve the original failure and the existing five-second test deadlines. Regression tests cover blocked reads, ignored SIGTERM and child errors.
- Turn the speed icon into a remembered Varispeed / Time Compress & Expand toggle. TCE preserves pitch during streamed audition and prepared Pro Tools media, using the same −99% to +200% slider, source-time regions, handles, gain, mono summing and Sync Points. Deterministic Signalsmith renders have distinct Smart Transfer identities; unity-speed media retains its existing identity. Live preview retains bounded windows, and offline DSP runs in a cancellable local worker. Update-Spot rebuilds FFmpeg once when raw float input support is missing.
- Widen search history and wrap complete query labels instead of ellipsizing them. Move Settings to the bottom row between Loop Playback and Quick Help, using the approved horizontal-slider icon, with access even without an open library. Add a separate Close Library X beside the library button and remove the in-app File menu and its unused dropdown handlers.
- Limit the test suite to four concurrent workers so real FFmpeg integration tests do not compete with dozens of simultaneous processes on Intel build machines. All tests and their verification assertions remain enabled.
- Make Duplicate Finder processing visible immediately, including waiting for background work, elapsed time, per-stage counters and safe cancellation. Add Send next 100 selected alongside the explicit full-set action; retain unprocessed selections after batches or cancellation. Default review initially loads only 50 groups/two copies each. File dates are cached by verified source stamp during scans and reused across restarts; older caches backfill once, while Reset to newest explicitly refreshes dates. Trash preflight now yields for cancellation and bounds path lookups while retaining both pre/post-confirmation checks and complete audio verification.
- Replace Duplicate Finder cards with a compact metadata table, expandable full details, sticky headings and 20/50/100 groups per page. Preselect extra copies across all groups while retaining the newest actual file modification date; split sets use their latest modified channel. Equal dates use stable filename/ID order, and unreadable groups stay unchecked. Add date/keeper indicators, progress/cancellation, Reset to newest and per-group/page selection controls. Choices persist across pages. Bounded concurrency and a 100,000-sound selection limit support large duplicate sets while retaining native confirmation, fresh verification, one complete copy per group and library/cache reconciliation.
- Add Find Similar from Selection… to Local waveform and result context menus. CLAP encodes only the selected source interval, including split/multichannel handling, and searches the existing index without replacing whole-file signatures or modifying media. Precise In/Out bounds are retained in history; long selections use three bounded ten-second excerpts. Background scans pause/resume around the query, and cancellation/library changes retain safe native shutdown.
- Add Settings → Pro Tools → Simplify filenames when spotting. This optional, persistent setting replaces accents/ligatures with plain letters and other symbols with underscores across generated filename fields. It covers Local, Internet, macros and consecutive sends; source names/metadata, stable media UIDs, verified Smart Transfer and split-channel suffixes are preserved.
- Keep Space assigned to Play/Pause after adjusting Volume, Varispeed or other waveform controls, in Local and Internet. Text entry and modal controls retain their normal keyboard behavior; holding Space toggles playback only once.
- Show the selected waveform region's source duration beside Varispeed in mm:ss:ms, while retaining In/Out display, copying and clearing.
- Remove the horizontal waveform zoom buttons, scrolling and associated preview-detail loading. The whole-file waveform and spectrogram remain visible; vertical display gain and dock resizing remain available.

## 1.2.0 — 2026-12-07

- Extended varispeed to +200% (3× normal speed), retaining the -99% minimum (1% of normal speed), 0% default/reset and 0.1-point steps. Shared validation, the slider, live audition, media processing and documentation use the same range; existing lower-rate media identities remain valid.
- Clarified Settings counters: Update Library now shows current physical-file and grouped-sound totals side by side, with unavailable entries separate. Totals are computed in the catalog reader and refresh after updates/duplicate cleanup. Pass progress explicitly labels physical files for Update Library and sounds for waveform/similarity/duplicate scans, with split examples and an explanation of historical totals.
- Updated Quick Help for Similarity settings loading stages/timing/retry, safe analysis shutdown, Duplicate Finder recovery/cancellation and catalog-associated duplicate-cache removal.
- Added animated Similarity Engine settings feedback with elapsed time and native database/counting stages while large indexes open or refresh. Existing settings remain visible during refresh, loading messages do not publish placeholder signature counts, and failures stop the indicator and offer Retry. Closing the panel removes its timer/listeners while the read completes in the background; opening settings never starts analysis or downloads.
- Fixed ONNX "Module did not self-register" after Duplicate Finder cleanup or native-engine recreation. Similarity now runs in a dedicated local Node process instead of a recreated thread inside Electron, giving each native runtime a fresh process. Cooperative cancellation/shutdown, cached models, saved signatures, scan checkpoints, audio/text queries and cached text pages are retained; no model download or library rescan is required.
- Added Settings → Duplicate Finder for complete decoded-audio equality across metadata/container differences, including logical split sets. Cached full-sample comparisons support Stop/Resume across restarts. Paged side-by-side metadata review starts unchecked and enforces keeping one complete copy per group in both UI and backend. The red macOS Trash action requires native confirmation, revalidates file identities and full decoded bytes against retained media, and never falls back to permanent deletion. Durable reconciliation updates library/FTS, waveform caches and similarity records after successful, failed or interrupted moves; incomplete split sets are marked unavailable for repair.
- Fixed quitting during a Similarity Engine scan: Electron now cancels its initial quit request, drains background cleanup and waits for native ONNX work and worker exit before quitting. Repeated Quit requests share the same shutdown; new scans, library operations and Pro Tools transfers cannot start during shutdown. Completed signatures and scan checkpoints remain available for Resume after relaunch. Cleanup failures keep the application open and report the problem instead of forcing termination.
- Unified the search-toggle tooltips as CLAP Audio Signature (find sounds similar to the selected clip) and CLAP Text Search (find sounds from an English description). Both explain their use of saved audio signatures independently of metadata, retain unavailable-state guidance and share accessible labels.
- Removed the fixed 100-result limit from CLAP Text Search. All eligible analyzed sounds are ranked once and loaded progressively in pages of 100; scrolling and global column sorting reuse cached scores without re-encoding text or rescanning audio. Home/End reaches the complete result set, and Select All, batch edits and ordered multi-Spot include unloaded rows. Added bounded page requests, expiring search sessions and changed-audio validation; audio-reference Find Similar retains its 100-neighbor limit.
- Fixed the audio fingerprint repeatedly enabling/disabling during CLAP text search while background signature counts changed. Readiness now reacts to stable mode/selection inputs rather than every progress object, while completed scans and newly analyzed selected sources still refresh it. The fingerprint's pulse animation is limited to its own audio-reference searches; live signature counts remain active.
- Fixed irrelevant CLAP text-search results caused by padding every description to 512 tokens. The pinned text graph accepts only input_ids and cannot mask those added tokens. Queries now use the reference sound-caption template, their actual token length and bounded truncation; short keyword queries retain the same acoustic context as full descriptions. Audio signatures, model files and the prepared audio index remain valid; no rescan or model download is required.
- Added local CLAP Text Search with the accepted sound-bubble toggle between Find Similar and Shuffle. English descriptions run on Enter against existing audio signatures, independently of filenames and metadata; no rescan is required. An optional, separately downloaded 129 MB text encoder/tokenizer is pinned to the existing model revision and SHA-256 verified. Results share relevance/column sorting, preview, metadata/Sync Points and single/multiple Pro Tools Spot. Normal search context is restored when leaving the mode; metadata macros remain metadata searches. Added mode-aware history, readiness/download/cancellation controls, stale-reply protection, cooperative worker shutdown and updated Help/credits.
- Fixed Sum to Mono and Export as Region hover text overflowing its tooltip box. Tooltip bodies now set their own wrapping and alignment independently of toolbar no-wrap styling; long text stays within the box while the existing delay, placement and dismissal behavior are retained.
- Added the real control icons beside their Help explanations, including Spectral, Ear Protection, Volume, Varispeed, Sum to Mono, Export as Region, AutoPlay, Loop Playback, Randomizer, Find Similar and selection-time copying. Shared the complex glyphs and toggle colors with the live controls to retain identical shapes and gradients. Waveform & Spectral keeps its plain heading and unframed layout.
- Refreshed Help for the gauge and transfer-option icons, adaptive sliders, current playback defaults, live Similarity signature counts, search refresh versus disk-cache rebuilding, safe library switching, catalog-associated signature cleanup and Internet-cache eviction. Removed the Waveform & Spectral heading icon, decorative waveform illustration and surrounding card frame.
- Made Command+A / Control+A explicitly select all text in the focused Local or Internet search field, preventing the shortcut from reaching result-selection handlers. Outside search, existing result-selection behavior is retained.
- Replaced the Export as Region checkbox/text with the accepted filled-clip toggle: a centered violet region with gray waveform handles extending beyond it when ON, and a short gray waveform when OFF. Retained the enabled-by-default state, delayed accessible help, transfer-time lock and existing full-handles/trimmed-media behavior. Updated Help for both transfer-option icons.
- Replaced the Sum to Mono checkbox/text with a compact downward-merge icon: jade green when enabled, gray when disabled, with delayed hover/focus help. Playback, averaging attenuation and Pro Tools/export processing retain the same state and behavior.
- Added the current library's saved Similarity-signature count beside the bottom sounds count while Find Similar is active. It updates from existing engine progress, without extra queries or scans; hover help points to updating/resuming analysis and explains that matching counts do not guarantee unchanged audio.
- Replaced the waveform toolbar's Varispeed text label with a compact gauge icon, retaining its percentage, accessible name, hover help and Option-click reset. Volume and Varispeed keep their preferred lengths when space permits and shrink as needed to accommodate selection times without adding a scrollbar or increasing toolbar height at 1080p.
- Fixed unsafe Similarity shutdown when opening another Local library during background analysis. Library changes now cancel pending work, drain native inference/decoding and outstanding reads, close the worker databases and wait for natural worker exit instead of forcefully terminating ONNX. Completed signatures and the durable scan cursor are retained; late progress from the previous library is ignored.
- Removed the redundant Active library / Reconnect source / Close Library row and the UCS CatID, iXML project/scene, Sample rate and Available only fields from Browse Local Libraries. Removed their renderer-only state and filter wiring; library selection, confirmed removal, channel filters, indexed metadata and database/MCP search capabilities are retained. File → Close Library remains available.
- Made the bottom Local library icon/name a compact button opening Browse Local Libraries. Browsing pauses audition while retaining the active catalog and background preparation; Local returns to results. Transfer/library-operation guards and keyboard activation remain available without adding a footer row.
- Reduced Ear Protection pumping by holding a stable per-sound attenuation reference from 400 ms weighted-energy measurements and observed peaks. Pauses, seeks and short digital gaps retain that reference; new sources reset it. Loudness and limiter requirements now combine as gain ceilings rather than multiplying two reductions, and a peak hold smooths low-frequency/transient behavior. Removed the numerical reduction readout from hover help and its unused worklet telemetry. Listening-only processing, peak ceilings, saved ON/OFF state and media/transfer identities remain unchanged.
- Fixed Similarity Engine retaining a library total captured before Update Library. Settings now refresh the current available logical-sound count separately from saved signatures. Added files extend paused, active or completed scan scopes while preserving the durable cursor, processed counters and existing analysis; count refresh never starts a scan or download. Late settings replies cannot replace newer progress or totals.
- Added monitoring-only Ear Protection with the simple ear icon between Full and volume and the accepted vertical red–orange–yellow ON gradient inside the icon, retaining the charcoal button background. It remembers its last choice, defaults OFF, uses frequency-sensitive downward compression and linked-channel lookahead peak limiting, and never boosts quiet recordings. Processing follows volume and the actual speaker monitoring mix, so a surround downmix cannot recreate a larger peak after protection. Source files, Pro Tools transfers and Smart Transfer identities remain unchanged. A processor failure stops playback instead of silently bypassing enabled protection.
- Added a persistent prepared similarity index. After one preparation following signature changes, later launches load a contiguous float32 matrix directly instead of rebuilding it from individual SQLite vectors. Exact scores and saved audio analysis are retained. Mutation tokens invalidate stale snapshots; checksums detect damage, atomic publication protects interrupted writes, and unavailable caches fall back to the authoritative signatures. Progress distinguishes preparation, saving and direct loading. The cache adds about 1.5 GB of local disk space for 700,000 signatures.
- Find Similar now explains its initial signature-loading delay while showing loaded/total progress. The notice appears only while the search cache is being loaded; subsequent searches reuse it and show the normal comparison message.
- Replaced the Randomizer's small font glyph with a 22 px crossed-arrow icon, balanced against Find Similar. The yellow active state and shuffle behavior are retained.
- Tightened All / Mono / Stereo / Poly spacing and removed the macro strip's 40%-of-window width cap, allowing additional macros to use available toolbar space while retaining blank window-drag space and horizontal overflow scrolling.
- Applied the Minimal / Fond doux macro design: neutral names, colored underlines, and matching shortcut digits and downward Auto Spot arrows in separate softly tinted squares after each name. Long names truncate while the indicators stay visible; saved settings, keyboard shortcuts and drag ordering are unchanged.
- Creating a waveform region now always pauses and stays at its beginning after release, regardless of AutoPlay or Loop Playback. Only Play/Space starts the selected region; browsing and plain-click AutoPlay remain available.
- Added persistent per-sound Sync Points with a green Add Sync Point button, waveform marker and ⌘, shortcut. Single-sound spotting aligns the saved point to the Pro Tools cursor; a Pro Tools time selection always retains fill priority. Placement accounts for regions, handles, varispeed and sample rate without changing Smart Transfer media identity. Right-click Clear Sync Point removes points from one or multiple selected rows without touching audio.
- Expanded persistent search history to 50 combined text and Similarity entries. Similarity entries retain their library and reference path, display a fingerprint icon and rerun Find Similar after resolving the current catalog row. The history menu remains available in Similarity view. Existing text history is retained; missing references and superseded lookups cannot substitute another sound.
- Spectral, AutoPlay and Loop Playback now restore their last ON/OFF states across launches, preserving the existing AutoPlay key and using ON only for a new profile. Sum to Mono and Export as Region moved to the bottom status bar immediately before the three toggles. Varispeed is 50% longer (27 rem versus 18 rem); preview volume remains 18 rem. All three toggles retain their 500 ms hover/focus explanations.
- Unified the bottom Spectral, AutoPlay and Loop Playback controls as 28 px icon buttons. Spectral retains its existing gradient; AutoPlay uses a yellow lightning icon and Loop Playback a blue infinity, with gray OFF states and delayed hover/focus explanations. Loop Playback defaults ON until a choice is saved and repeats the active region or whole file using bounded audio windows and decoded EOF. OFF plays the active range once and stops at its end. Loop changes retain source position, varispeed and cached audio; listening mode does not change Pro Tools media or transfer identities.
- Fixed Prepare & Spot disappearing from all views after a negative or failed startup capability check. On macOS, the button and ⌘B now rely on platform support and the existing live target validation at send time. Target-read errors remain visible and retryable; the obsolete availability IPC/preload probe is removed. Non-macOS visibility and transfer validation are retained.
- Similarity now uses two lines beside search: its order label and the selected result's score relative to the original reference. The original shows 100%; other scores use the existing CLAP cosine value on a 0–100% display with up to one decimal. Selection, column sorts and context-reference changes update the percentage without another analysis or search.
- Moved MCP Server out of Freesound/API Keys into its own Settings → External Integrations section. MCP remains temporarily disabled; the new section explains its purpose without loading Freesound credentials or enabling the server.
- Similarity results now keep the original reference as their first row, followed by up to 100 related sounds. Column sorting applies to the other rows; the reference remains first and appears once. The reference stays available even without related matches, and its Popularity updates survive re-sorting. Display order also applies to multi-sound Spot and batch numbering.
- Restored Find Similar… in the Local result context menu alongside the fingerprint button. Both share the same saved-analysis checks and search path. The menu uses one clicked sound; multiple selections and unavailable/unprocessed references are disabled. A context search within similar results changes the reference while preserving the original normal-search context for the fingerprint return action.
- Reorganized Help into navigable topics, with dedicated Similarity and Internet sections, current library preparation instructions and delayed-tooltip guidance. Added About with version, maintainer/contact, both upstream forks, primary technologies/models and license credits. Updated the Similarity notice to reflect automatic availability and manual downloads/scanning.
- Removed the redundant Filtered badge from the bottom status bar.
- Added matching hover/focus tooltips to Find Similar, Randomizer and Spectral with a 500 ms delay. Brief pointer passes cancel the pending tooltip; clicks, pointer presses and Escape dismiss it. Disabled Find Similar still explains unavailable analysis, and Spectral opens upward above the status bar.
- Removed the Enable Similarity Engine box, stored preference gate and activation IPC. Find Similar is available automatically for a selected clip with a current saved analysis, including profiles previously set to off. Download and full-library scanning remain manual; Pause/Resume, existing model files, signatures and progress are retained.
- Rewrote Similarity Engine settings around model download, audio-only excerpt analysis and the existing Find Similar workflow. Explained pause/resume, refreshing analysis, storage and sampling limits; removed outdated wording about future search integration.
- Similarity Engine in Settings now uses the same fingerprint icon as Find Similar.
- Moved library reindexing into Settings → Update Library. Added separate resumable discovery and metadata phases, current folder/file, pending folders, exact post-discovery total, added/updated/unchanged/remaining/error counters, Stop and Resume after restart. Durable SQLite queues and catalog changes/checkpoints commit together; existing IDs, Popularity and manual categories are preserved. Only a completed error-free pass reconciles split sets and marks absent files unavailable. Settings can close during an update; initial import opens this panel. Removed the old File/manager action, thin progress row and blocking scan overlay.
- Moved library waveform preparation from File into Settings → Waveforms, with current filename, checked/total, generated, reused, remaining and failed counts. Stop saves the last completed-file position in the local catalog; Resume continues there after a restart. Completed passes offer Update to check new/changed indexed media and retry unreadable files using the existing compact persistent cache. Settings can close without interrupting preparation; library changes/reindexing stop it safely, and foreground audio/Spot retain priority. Shared the existing bounded scan/checkpoint logic with Similarity Engine without changing saved similarity data.
- Disabled Find Similar for references without a current saved analysis. Its hover/focus tooltip explains unprocessed clips, changed media and temporary unavailability even while the button is disabled. Readiness updates on selection, library changes and scan progress. Search rechecks the reference and never implicitly analyzes an unprocessed clip.
- Added the Local fingerprint Find Similar toggle immediately before Shuffle, with the same active yellow background. It queries the selected reference, defaults to descending similarity, supports independent column sorting and restores the prior normal search context when disabled. Canceled/late replies are ignored; displayed order is retained for multi-clip Spot and batch metadata numbering. Foreground queries temporarily interrupt/resume background scanning. Exact scoring uses a warm signature matrix and the existing native CPU runtime, without another learned model or download; cache preparation is cancellable and scan updates are applied incrementally.
- Moved Similarity Engine to Settings with persistent analysis progress and explicit full-library scanning. Replaced the experimental Lab with persistent configuration. Scans page through the complete catalog, save a durable cursor after each file and resume without rereading the completed prefix after Pause or restart. Settings can close while scanning continues; foreground audio/Pro Tools temporarily pause and automatically resume it. Source disconnects retain the interrupted position. Existing model files and signatures are preserved.
- Fixed cached Monterey updates retaining an obsolete Vite build configuration and omitting the Similarity worker. Updates now synchronize build configuration, TypeScript configuration and application resources. Packaging refuses incomplete compiled output before modifying the existing application.
- Added an experimental Local Similarity Lab: optional pinned/verified 34 MB CLAP model, bounded sample/selection analysis in a background worker, persistent per-library signatures, resumable work, phase-safe excerpt preprocessing, exact cosine ranking, duplicate-excerpt exclusion and comparative audition. Reference analysis, ranking and total request time are reported separately. No audio, metadata or catalog edits are made; no full-library analysis starts automatically. Monterey packaging installs and unpacks the native inference dependencies and checks their deployment targets. This prototype requires target-Mac relevance/performance validation before a production-scale similarity index.
- Remembered the selected Internet source across restarts. Unavailable providers temporarily fall back to Openverse without overwriting the saved preference; Search All Sources still starts unchecked.
- Increased Freesound search batches from 20 to 100 results, including subsequent More results requests. Existing license checks, deduplication and original/preview handling are retained.
- Clarified Freesound Settings with three numbered steps, separate URL/Callback URL copy controls for the Freesound website, explicit preview/original connection status and guided full-address authorization. Returning users can expand the website setup instructions; existing credential storage and authorization behavior are retained.
- Fixed HTTP 406 when loading Freesound originals: download requests retain audio preference while allowing API content negotiation before the media response or CDN redirect. Downloaded content remains validated, and OAuth credentials are still stripped from redirects.
- Fixed metadata saving for RIFF/RF64 files missing the final alignment byte of an odd-sized chunk. Complete terminal payloads are accepted and padding is normalized only when metadata changes; truncated payloads remain rejected. Audio verification compares exact sample bytes, while format/unknown chunk payloads and external trailers are preserved. Unchanged metadata retains the original container byte-for-byte.
- Temporarily disabled the MCP server and its Settings control, including saved opt-ins. Added Settings → API Keys → Freesound with the credential-creation link, validation, encrypted local storage and conditional Internet provider availability. Optional PKCE OAuth account connection enables original-file downloads with automatic token refresh; disconnected searches use labeled HQ previews. Download credentials are scoped to the Freesound API and stripped from redirects. Disconnect/removal retain cached and session audio; keys/tokens stay out of renderer storage, provenance and installers.
- Added automatic 5.0-to-5.1 delivery with a silent LFE, preserving the five source channels and their levels. Supports standard rear/side 5.0 layouts, current processing and single/sequence Spot. The derived media has a distinct stable Smart Transfer identity; existing six-channel media and other channel-compatibility rules are unchanged. Unidentified five-channel layouts remain blocked to avoid incorrect routing.
- With Auto-play enabled, finishing a waveform selection now restarts audition at its beginning, including backward drags. Auto-play off and multiple result selections remain silent; source changes invalidate an unfinished drag.
- Removed the redundant selection banner above the result table. The bottom status bar retains the selection count, without shifting results when multiple sounds are selected.
- Restored macOS Command+V, including Keyboard Maestro's Insert Text by Pasting, while keeping the compact native menu. Paste and paste-and-match-style use Electron's native editing commands, preserving focused-field selection, clipboard/input events and undo without a duplicate menu paste.
- Added consecutive Prepare & Spot for multiple Local selections, in displayed sort/Shuffle order on the same Pro Tools track. Full clips start at the original insertion and advance by their exact processed sample lengths; a time selection does not cap the batch. Current processing and verified Smart Transfer are retained. Channel stacks stay aligned per sound. Preparation supports cancellation between confirmed handoffs; failures stop the remainder and report the confirmed count, without replaying completed clips. Popularity and usage marks update per confirmed sound.
- Added session-only dimming for already-auditioned rows across all result columns. The mark follows successful playback start, including partial listens and autoplay; selection, preparation and failed/canceled playback do not mark a sound. It survives searches and window recreation, resets on application restart and retains separate bold styling for confirmed Spots. Internet results retain the mark across repeated searches.
- Added drag-and-drop macro ordering with insertion feedback, scrolling at strip edges and persistent order. Context-menu Move Left/Right offers a keyboard alternative. Reordering keeps each macro's settings and shortcut, cancels pending automatic macro work and never triggers a search or Spot; failed storage writes keep the prior order.
- The main window now opens maximized, using the available desktop area without entering fullscreen.
- Waveforms now keep their bright played-state color across the entire sound, without changing brightness behind the playhead. Spectral uses white bars at a constant 85% opacity. Selection borders and the playhead remain visible; audio, spectral analysis and cached data are unchanged.
- Added ten optional persistent macro shortcuts, Command+1 through Command+0 (Control on Windows/Linux), with unique assignments, square number badges and the same search/automatic Spot behavior as clicking. Dialogs, context menus, Internet and active transfers block invocation. Removed the redundant channel-count text before the waveform zoom controls.
- Rebuilt Internet results around the Local-style table, shared waveform dock and direct Prepare & Spot, including regions, varispeed, mono summing, Export as Region, verified media reuse, Popularity and session highlights. Added keyless Archive.org, NASA and GBIF alongside Openverse and Wikimedia Commons. Search All Sources starts unchecked; individual-source search starts with Openverse. CC BY results retain attribution without a separate inclusion toggle. Downloads are cancellable, validated and cached within 1 GiB, with a 256 MiB per-file limit. Source rights and preview quality remain visible; attribution is retained in session transfer records.
- Replaced the default native menus with a minimal Slip Sound PT menu on macOS. Quit is explicitly enabled and bound to Command+Q; native editing/window shortcuts remain registered without visible menus.
- Added A-weighted display sensitivity and a brighter treble blue so strong bass does not obscure audible midrange/treble detail. Raw spectral caches and audio processing remain unchanged.
- Increased Spectral contrast around dominant bands, suppressing secondary frequencies with nonlinear opacity and adding restrained highlights to the strongest energy. Existing spectral caches remain usable.
- Added a default-on Spectral toggle left of Auto-play: a global 40 Hz–16 kHz logarithmic spectrogram over waveform lanes, with frequency-based rainbow colors, zoomed-window analysis, cancellable streaming FFT and a 100 MiB total cache. Playback and Spot retain priority. The Monterey updater enables the native spectral filters and raw-video output once.
- Added a dropdown after the search magnifier for the last 25 distinct completed queries, with persistent history, keyboard navigation and one-click search replay. Replaying a query does not repeat its macro's automatic Spot or Clip Gain.
- Added per-macro Clip Gain between Search Term and Color, with a unity default, visible active gain and baked automatic/manual Pro Tools delivery. Smart Transfer uses gain-aware stable media UIDs, preserving existing unity-gain identities. The Monterey updater enables the volume filter with a one-time FFmpeg rebuild.
- Added a default-off Shuffle toggle beside Local search, randomizing the full matching set anew for every automatic search, Enter or macro, with stable paging and restored column sorting when disabled. Automatic macros still spot the most popular match.
- Fixed missing Soundminer Description metadata when the BWF description is empty. Display, search, sorting, metadata editing and generated names now use the embedded Description; one Reindex Library pass refreshes existing catalogs while preserving IDs and Popularity.
- Added waveform selection In/Out clipboard copying, paired paste into macros and millisecond-precision source regions (mm:ss:ms), retaining second-only saved inputs.
- Added saved mm:ss In/Out source regions for automatic macro Spot, consolidated color editing into Edit Macro, and fixed Play/Pause/Loading button width.
- Added an opt-in Automatically Spot Most Popular Result setting per macro, using database-wide Popularity ranking, native Prepare & Spot and guards against stale searches, unavailable media and changed Pro Tools targets.
- Added persistent toolbar search macros with named boolean queries, immediate search execution, contextual creation/editing, ten muted preset colors matching the interface, Cancel and confirmed deletion.

## 1.1.0 — 2026-11-25 — Slip Sound PT

Complete feature parity with Soundminer for the maintainer's sound-library and Pro Tools workflow.

- Renamed the application, native executable, installer, window titles, help and integrations to **Slip Sound PT**. Version 1.1.0 is visible in Quick Help and Settings.
- Retained existing profile directories, catalog IDs, Popularity, preferences, browser storage and macOS bundle identity. The existing-build updater accepts both the former Beta bundle and the new application name.
- Added WAV/BWF single and batch metadata editing, preview-before-save tools, split-safe filename renaming and index updates that preserve file IDs and Popularity.
- Added Export as Region: preserve full handles or create selection-only media with a distinct verified identity.
- Consolidated transfer records in one indexed `.slip-sound/transfers.sqlite` registry and corrected grouped minus exclusions in boolean search.
- Reduced fixed Spot overhead with a persistent PTSL helper, concurrent target inspection and decoder-free repeat preparation for verified WAVs and split sets. Added per-stage timing diagnostics.
- Added ⌘B / Ctrl+B, vertical waveform display gain, compact native macOS window controls, a draggable toolbar and muted control colors. Spotted sounds use bold, brighter text.
- Updated Quick Help to cover current search, metadata, audition and Pro Tools workflows.

## 1.0.1 — 2026-11-20 — Personal Soundminer workflow beta

This beta reaches feature parity with the maintainer's personal Soundminer workflow: local-library search, multichannel audition and direct placement into Pro Tools.

- Local Libraries replaces saved Projects, with offline browsing, reconnection, incremental reindexing and confirmed removal with optional catalog-only deletion.
- Indexed SQLite search and sorting support large catalogs, with virtualized rows, permanent infinite scrolling, complete Home/End navigation and resizable metadata columns.
- Boolean search supports grouped comma/OR alternatives, AND, NOT, trailing prefix wildcards and quoted exact words/phrases. Four characters trigger automatic search; Enter also submits shorter complete expressions.
- Expanded read-only Soundminer SMED, ID3 and iXML metadata indexing recovers Description, Category, Library and Source. Compatible stereo/5.1 split WAV sets appear as one logical sound.
- Compact cached waveform overviews, up to eight visible channel lanes, visual normalization, a resizable preview dock, windowed long-file playback and initial digital-silence skipping improve auditioning.
- Live varispeed (-99% to +100%), preview volume up to 200%, Option-click resets and Sum to Mono share the compact audition controls. Varispeed and mono summing apply to generated media.
- Prepare & Spot follows the active saved Pro Tools session, retains full handles, fills time selections up to the available source length and stacks discrete stereo/poly channels on mono tracks.
- Stable media UIDs and verified smart transfer reuse interleaved/split session media, including after Pro Tools appends its import metadata. Progress, safe preparation cancellation, target checks and conservative identity verification remain active.
- Local Popularity increments once per confirmed Spot; session-only highlights mark successfully sent sounds. Generated media names use metadata with a 150-character total limit.
- The charcoal interface removes unused Effects, Slice, Loop, manual-export and drag-out tools, keeping Prepare & Spot as the library delivery action.
- README rewritten with an application screenshot, current functionality, installation guidance and both upstream sources credited.

Validated target: Intel macOS 12.7.6 and Pro Tools Ultimate 2024.3.1. Upgrading from the 1.0.0 baseline requires one Reindex Library pass for the expanded metadata and split grouping; existing records and Popularity are preserved.

## 1.0.0 — 2026-11-17 — Slip Sound Seb baseline

First baseline release of this fork, derived from the GuillaumeAZ codebase and the original Slip Sound 2.3.0.

- Validated on Intel macOS 12.7.6 with Pro Tools Ultimate 2024.3.1.
- Direct Spot for full sounds, regions and processed audio using PTSL 3 and the legacy macOS Spot protocol.
- Persistent Spot WAVs in the session's Audio Files folder, with target validation and macOS automation consent.
- Dedicated Monterey-compatible FFmpeg and Electron packaging with native Alias, architecture and SQLite checks.
- Clean application packaging excludes personal settings, catalogs, audio libraries and MCP connection files.
- Repository cleanup and a single npm dependency lockfile.

The application bundle retains its existing identity to preserve settings for current users. New users start with an empty local profile.

The entries below document the upstream Slip Sound release history.

## v2.3.0

### Added

- Folders view ([#3](https://github.com/Stuyk/slip-sound/issues/3)): browse your library by its real folder structure. Switch the left sidebar between **Categories** and **Folders**.
  - Expand and collapse folders. Each folder shows how many sounds are in it and everything under it. Expand/collapse all works on the top level, and your expanded folders are remembered for each library.
  - Click a folder to show only the sounds in it and its subfolders. Search, channel, duration and favorite filters all still apply inside it, and so do Select All and Export. Click it again, or the chip next to the search box, to clear it.
  - Filter folders by name; matching folders open up to show where they are.
  - Switching between Categories and Folders clears the other view's filter, so the list is never narrowed by something you can't see.
  - The MCP `search_sounds` tool takes a new `folder` option (absolute, or relative to the library root, e.g. `Foley/Cloth`).
- Right-click a sound for its actions: Play, Effects, Slice, Seamless Loop, Export, Reveal in File Manager, Show in Folders, Copy Path, Favorite, Set Category and Clear Category. With several sounds selected, right-clicking one of them acts on the whole selection.
- Undo and redo for library edits (`Ctrl+Z` / `Ctrl+Shift+Z`, or Edit → Undo/Redo, which name what they'll undo). Covers category changes and favorites, including bulk edits; a toast after each edit has an Undo button.
- Tools connect to each other:
  - **Slicer → Effects:** add effects to every slice at once, then drag or export them with their slice names.
  - **Seamless Loop → Effects:** add effects to the finished loop (fades are skipped so it stays seamless).
  - **Effects → Slicer / Seamless Loop:** "Slice result…" and "Loop result…" open the processed sound in that tool.
- Drag Exports settings in Settings: see the folder, open or change it, and pick the WAV format. The first time you drag out a region or Effects result in a session, a toast says where the copy was saved, with a button to open the folder.

### Changed

- The sidebar is never narrower than 290px, so the Categories/Folders toggle and its buttons always fit. Sidebars saved at a narrower width open at the minimum.
- Search matches each word on its own, in any order: "door squeak" finds `Squeaky_Door_02.wav`. Words inside names joined by `_`, `-` or `.` are now found too ("squeaky" went from 57 to 67 matches in a 178k library), accents are ignored, and folder names are searchable ("rain" finds sounds in a `Rain` folder). Existing libraries update their search index automatically the first time they're opened (about a second for 178k sounds).
- The main waveform loads much faster for long files. It's now read and cached by the app instead of decoding the whole file every time you select a sound, so revisiting a sound is instant. Files that can't be read now say so on the waveform instead of showing nothing.
- Times use one format everywhere (`m:ss.mmm`): the main waveform, region chip, Effects, Slicer, Seamless Loop and the Export dialog.
- The status bar no longer repeats the result count the search box already shows; it shows the library size ("178,825 sounds").
- The right-click menu component was restyled to match the app (32px rows, stays on screen near window edges).

### Fixed

- The CI test step now downloads ffmpeg before running the processing tests.
- Sounds whose file headers report a wrong sample rate (some OGG files) now show their real length on the main waveform.

## v2.2.0

### Added

- Effects ([#3](https://github.com/Stuyk/slip-sound/issues/3)): a tool window for quick fixes before a sound goes into your timeline. Open it with **Effects…** under the waveform, File → Effects…, or `Ctrl+P`. It works on the selected sound, its trimmed region, or a whole multi-selection.
  - Reverse, mono, speed (pitch follows like tape, or keep pitch), pitch shift in semitones that keeps the length, fade in/out with four shapes, and level: change volume, normalize the peak, or normalize loudness (LUFS) with a peak ceiling. Normalizing applies one clean volume change, so dynamics are untouched. A readout shows the sound's loudness and how much the volume will change.
  - Original and With effects waveforms, one above the other. Play either one, click a waveform to play from there, and press `B` to switch between them without losing your place. For a multi-selection, step through the sounds with `←`/`→`.
  - Drag the result straight into your editor, or Export. With several sounds selected, both apply the effects to all of them; the drag is ready once every file is rendered (up to 50 sounds).
  - Presets: nine built-ins (Reverse Swell, Pitch Down Monster, Slow-Mo, Streaming −14 LUFS, Broadcast −23 LUFS, …) in a sidebar, plus save, update, delete, and import/export of your own as JSON.
  - The Export dialog has an **Effects** picker. It's set to None unless you came from the Effects window, so any export (batch, Slicer slices, Seamless Loop) can use a preset. For loops, fades are skipped so the loop stays seamless. The MCP `export_sound` tool takes a new `processing` option.
  - Processed files get a suffix describing the effects, e.g. `door_slam__rev_p-3.wav`. Originals are never changed. The main list and waveform always play and drag the original.
- Drag Exports: dragged-out regions and processed sounds are saved to a persistent folder, `~/Slip Sound/Drag Exports` by default. Editing projects (DaVinci Resolve, Premiere, …) no longer lose them when the OS clears its temp folder. A **Drag Exports** dropdown in the status bar lists recent files and has buttons to open, copy the path, change the folder, set the WAV format, or clear the folder (to the trash).

### Fixed

- Dragging a region out no longer downgrades 24-bit sources to 16-bit. Drag-outs default to 24-bit WAV at the source sample rate.

## v2.1.0

### Added

- Slicer (`Ctrl+K`, the **Slice…** button under the waveform, or File → Slice Sound…): mark any number of regions on one sound and export each one as its own file.
  - Drag on empty space to add a slice; drag its edges to trim or its middle to move it. Slices can overlap.
  - Press `M` while playing to mark a slice's start, then `M` again to mark its end.
  - Auto-Detect splits the sound on silence, with adjustable threshold and minimum gap.
  - Zoom with `Ctrl+Wheel` or `+`/`-`/`0`, pan with the wheel or the overview strip.
  - Each slice gets an editable output name (defaults to `<file>_01`, `<file>_02`, …) and editable start/end times.
  - Undo/redo (`Ctrl+Z` / `Ctrl+Shift+Z`). Slices are kept for each file until the app closes.
  - Exports go through the regular export dialog, so format, sample rate and bit depth all work as usual.
- Seamless Loop (`Ctrl+L`, the **Loop…** button under the waveform, or File → Make Seamless Loop…): turn a region into a click-free loop.
  - Drag to pick the region (or start from the region selected in the main waveform); drag edges to trim, middle to move.
  - The last part of the region (the tail) is crossfaded over the start (the head). The loop comes out shorter by the crossfade length, and its end runs straight back into its start.
  - Adjustable crossfade length (up to half the region) with Equal Power or Linear curves.
  - Live preview with A/B (`B`) between the seamless loop and the raw region loop; changes are heard immediately.
  - The result view plays the loop twice with the loop point marked, so the seam is visible.
  - Exports through the regular export dialog (any format, sample rate, bit depth).

## v2.0.0

### Changed

- Layout is now DCC based, and standardized across the whole app.
- TailwindCSS is now fully utilized.
- Everything has IDs now.
- Reusable components applied everywhere.

## v1.2.0

### Fixed

- Loud static bursts on seek/loop: audio protocol now serves HTTP Range requests (206 partial content) instead of always returning the whole file.
- Region playback: all play paths (auto-play, double-click, Space) now start inside the selected region.
- Regions ending at the end of the file now loop instead of stopping.
- Region loop point is timer-driven, so playback no longer overshoots the region end (especially when the window is unfocused).
- Region highlight and loop now use the same minimum length (0.03s).
- Space no longer stops working after using the volume slider.
- Moving the volume slider while muted now unmutes.
- Deselecting a sound no longer triggers a bogus audio load.

## v1.1.1

### Added

- Ability to disable auto-categorization in settings.

## v1.1.0

### Added

- Global Ctrl/Cmd+A shortcut: `selectAllFiltered()` selects every sound matching active filters, not just visible/loaded rows.
- Transactional bulk category APIs (`setCategories`, `clearCategories`) in `src/main/db.ts`, wired through IPC (`src/main/index.ts`) and preload (`src/preload/index.ts`) for efficient large-selection edits.
- Ctrl/Cmd+A shortcut documented in README and in-app HelpModal.
- Unit tests for select-all and filtered selection behavior.

### Changed

- Multi-selection storage switched from index-based `Set<number>` to path-keyed `Map<string, SoundRow>`, so selection, drag, export, and category operations work correctly across infinite scroll, including unloaded items.
- Select-all guarded by a `selectAllSeq` counter to avoid race conditions from rapid/concurrent triggers.
- CI/CD: pull requests now only run a simple check (install, tests, build) instead of full packaging.
- CI/CD: main-branch build/release now stops immediately if `package.json` version has already been released, skipping build entirely.
- CI/CD: added macOS build/release (`--mac`), producing `.dmg`/`.zip` artifacts alongside Linux and Windows.
- Multi-select toolbar switched to icon buttons with tooltips (Export, Set Category, Clear Category, Clear selection), and added a Clear Category action for the current selection.
- Multi-select toolbar icons enlarged (14px → 18px) for readability, and Tag icons swapped for clearer filled designs.
