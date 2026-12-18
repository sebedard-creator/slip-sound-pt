# Slip Sound PT

A sound-effects library manager for audio post-production. Search large local soundbanks, audition multichannel audio, find sounds with CLAP, edit metadata and spot directly into Pro Tools.

**Version 1.3.0** · [Using FX](#using-fx) · [Download for macOS Intel](https://github.com/sebedard-creator/slip-sound-pt/releases/download/v1.3.0/Slip-Sound-PT-1.3.0-macOS-Intel.dmg) · [SHA-256](https://github.com/sebedard-creator/slip-sound-pt/releases/download/v1.3.0/Slip-Sound-PT-1.3.0-macOS-Intel.dmg.sha256) · [Release notes](https://github.com/sebedard-creator/slip-sound-pt/releases/tag/v1.3.0) · [Changelog](CHANGELOG.md) · [GPL-3.0-or-later](LICENSE)

![Local search with macros, Spectral waveform and the FX panel in Slip Sound PT 1.3.0](docs/images/slip-sound-pt-library.png)

## Features

| Area | Feature | Behavior |
| --- | --- | --- |
| Local libraries | Large catalogs | SQLite indexing, virtualized rows and progressive loading; tested with a library of **600,000+ sound effects**. Multiple libraries and offline catalog browsing are supported. |
| Local libraries | <img src="docs/icons/library.svg" width="24" height="24" alt="" /> Library manager | Add, open and switch libraries. Removal requires confirmation; optional catalog/cache deletion leaves source audio intact. |
| Local libraries | <img src="docs/icons/update.svg" width="24" height="24" alt="" /> Incremental updates | Discover new files and refresh changed metadata without rebuilding everything. Stop/Resume preserves completed work across restarts, including discovery queues. |
| Local libraries | Clear totals | Settings separates indexed physical files, grouped sounds, unavailable entries and historical pass counts. A stereo split set is two files and one sound. |
| Local libraries | Embedded metadata | Index Description, Category, Library and Source from supported BWF, iXML, UCS, Soundminer SMED and legacy ID3 metadata. Categories come from embedded fields. |
| Local libraries | Split sources | Compatible stereo and 5.1 split WAV sets appear and operate as one sound. |
| Search | <img src="docs/icons/search.svg" width="24" height="24" alt="" /> Boolean queries | AND, OR, NOT, commas, grouped parentheses, quoted words/phrases and prefix matching with trailing `*`. Case and accents are ignored. |
| Search | Search as you type | Automatic metadata search begins at four characters. Enter runs shorter queries. Metadata, filenames and folders are searchable. |
| Search | Result columns | Channel, Description, Category, Library, Duration, Popularity, Source and Filename. Duration uses `mm:ss`. |
| Search | Table controls | Sort indicators, manual column widths, double-click autofit, continuous scrolling and complete Home/End navigation. Select All includes unloaded matching results. |
| Search | Channel filters | All, Mono, Stereo and Poly, with Poly covering three or more channels. |
| Search | <img src="docs/icons/history.svg" width="24" height="24" alt="" /> History | Recall the last 50 distinct metadata, audio-similarity and CLAP-text searches across restarts. History replay does not trigger automatic Spot. |
| Search | <img src="docs/icons/shuffle.svg" width="24" height="24" alt="" /> Shuffle | Randomize the complete matching set independently of column sorting. Each new search reshuffles; subsequent pages retain that order. |
| Macros | Saved searches | Named metadata queries with ten preset colors, persistent ordering and drag-and-drop or contextual reordering. |
| Macros | Keyboard assignments | Ten unique shortcuts, **⌘1–⌘0**, shown on the macro buttons. Right-click a macro to edit or add another; deletion requires confirmation. |
| Macros | <img src="docs/icons/auto-spot.svg" width="24" height="24" alt="" /> Automatic Spot | Optionally send the most popular matching result immediately. Save source In/Out bounds in `mm:ss:ms`; copy a waveform selection and paste both bounds into a macro. |
| Macros | Clip Gain | Save −144 to +36 dB per macro. Gain is rendered into automatic and subsequent manual sends; a new manual search resets it. Smart Transfer distinguishes different gains. |
| Usage | Popularity | Each confirmed Pro Tools Spot adds one to the sound's persistent counter. |
| Usage | Session marks | Auditioned rows dim; spotted rows use bold text. These visual marks reset when SS restarts. |
| Audition | [FX · PHAT & VERB](#using-fx) | Hear compression, saturation and room, corridor or hall reverb before spotting. Active effects follow the sound into Pro Tools. |
| Audition | Multichannel waveforms | Up to eight individual channel lanes, normalized whole-file overviews, a resizable dock and vertical display gain. Selection duration appears beside Varispeed in mm:ss:ms. Display gain does not change audio. |
| Audition | Long-file preview | Windowed decoding avoids loading an entire long recording for audition. Initial digital silence is skipped automatically. |
| Audition | <img src="docs/icons/autoplay.svg" width="24" height="24" alt="" /> AutoPlay | Audition while browsing or clicking a waveform. Drawing a region pauses at its start; releasing the selection does not restart playback. |
| Audition | <img src="docs/icons/loop.svg" width="24" height="24" alt="" /> Loop Playback | Repeat the selected region or whole sound during listening. AutoPlay, Loop and Spectral restore their previous ON/OFF states. |
| Audition | <img src="docs/icons/volume.svg" width="24" height="24" alt="" /> Listening volume | 0–200%, independent of delivered audio. Option-click resets to 100%. |
| Audition | <img src="docs/icons/ear-protection.svg" width="24" height="24" alt="" /> Ear Protection | Frequency-sensitive attenuation and peak control improve listening consistency without boosting quiet recordings. Listening only; this is not a calibrated acoustic safety limit. |
| Audition | <img src="docs/icons/varispeed.svg" width="24" height="24" alt="" /> Varispeed / Time Compress & Expand | Click the speed icon to switch between linked speed/pitch and pitch-preserving time compression/expansion. Both use −99% to +200% (0.01× to 3× normal speed), during listening and in delivered media. The mode is remembered; Option-click or a new search resets speed to 0%. |
| Audition | <img src="docs/icons/spectral.svg" width="24" height="24" alt="" /> Spectral | A global time/frequency spectrogram overlays the waveforms, from 40 Hz to 16 kHz. Bass is red, treble blue; dominant bands receive stronger emphasis. Analysis is on demand with a 100 MiB cache. |
| Audition | <img src="docs/icons/waveforms.svg" width="24" height="24" alt="" /> Waveform preparation | Prepare compact persistent overviews in Settings. Progress, errors and Stop/Resume survive restarts; unchanged overviews are reused. Playback and Spot take priority. |
| Pro Tools | Prepare & Spot | Send the selected sound or region to the selected track and edit position with **⌘B**. Media matches the session's sample rate/bit depth and goes into its **Audio Files** folder. |
| Pro Tools | <img src="docs/icons/export-region.svg" width="24" height="24" alt="" /> Export as Region | **ON, default:** retain the full processed sound and spot the selection as a region with editable handles. **OFF:** render only the SS selection as a separate WAV. VERB temporarily disables this option and includes the decay. Without a selection, both send the full sound. |
| Pro Tools | Selection fill | A Pro Tools time selection limits the placed region. A short source ends naturally, without repeating or padding to fill the remainder. |
| Pro Tools | Multiple-sound Spot | Place selected Local results consecutively on the same track in result order, including Shuffle. A Pro Tools time selection does not trim this sequence. |
| Pro Tools | Channel-aware delivery | Use interleaved media for matching multichannel tracks. On a mono track, stack stereo `.L/.R` or numbered poly channels at the same position. |
| Pro Tools | <img src="docs/icons/mono.svg" width="24" height="24" alt="" /> Sum to Mono | Average every channel with `1/N` attenuation, for listening and delivered audio. |
| Pro Tools | 5.0 to 5.1 | Insert a silent LFE when sending a recognized 5.0 source to a 5.1 track, preserving the five source channels. |
| Pro Tools | Sync Points | Save a point at the library playhead with **⌘,**; clear points from the context menu. Later sends align that point to the Pro Tools cursor. A Pro Tools time selection takes precedence; points persist across restarts. |
| Pro Tools | Verified Smart Transfer | Reuse session media only after content/processing verification. Stable base UIDs cover interleaved and split representations; a hidden `.slip-sound` folder stores transfer records. |
| Pro Tools | Delivery filenames | `Description_Category_Library_Source`, limited to 150 characters including UID, suffixes and extension. Truncation prioritizes Source, Description, Library, then Category. |
| Pro Tools | Filename compatibility | Optional Settings → Pro Tools cleanup converts accents to plain letters and symbols to underscores when spotting. The choice persists; source names, metadata and media UIDs stay unchanged. |
| Pro Tools | Progress and cancellation | See preparation and placement progress. Cancel before handoff; completed clips remain placed. Session/track/cursor changes stop an unfinished sequence. The current session folder/name is visible in the toolbar. |
| Similarity | Audio signatures | Optional **34 MB CLAP audio model**. Analyze one excerpt up to ten seconds, or beginning/middle/end excerpts for longer files, using the strongest channel. Short events outside those excerpts can be missed. |
| Similarity | <img src="docs/icons/similarity.svg" width="24" height="24" alt="" /> CLAP Audio Signature | Find related sounds from an analyzed reference. The original stays first, followed by up to 100 neighbors. Sort columns independently or restore similarity order. |
| Similarity | Selection reference | Select a Local waveform region and right-click → **Find Similar from Selection…**. CLAP analyzes only that source region against the existing index, without replacing saved signatures. History retains its In/Out bounds. |
| Similarity | <img src="docs/icons/clap-text.svg" width="24" height="24" alt="" /> CLAP Text Search | Describe a sound in English and press Enter. The optional **129 MB text model** searches existing audio signatures independently of metadata, without another library scan. |
| Similarity | Progressive text results | Rank all eligible analyzed sounds, then load pages of 100. Sorting, Home/End, Select All and multi-Spot cover the complete result set without rerunning the model per page. |
| Similarity | Scores | The selected result shows its cosine resemblance/relevance percentage. Scores are not probabilities or proof of identical media. |
| Similarity | Resumable analysis | Explicit full-library scans, saved checkpoints, error counts and live totals. Pause/Resume retains completed work after restart. Prepared search indexes are reused between launches. |
| Similarity | Local processing | Audio analysis and CLAP text queries run locally after model download. Audio and descriptions are not uploaded. Native analysis stops safely on quit or library changes. |
| Metadata | <img src="docs/icons/metadata.svg" width="24" height="24" alt="" /> Single-sound editing | **⌘I** or **Edit Metadata** opens Description, Category, Library and Source for WAV/BWF, including split sets. Save writes source metadata and refreshes the catalog. |
| Metadata | Batch editing | Set, Append/Prepend, field Copy, fixed-width numbering and character removal. Review a paged Before/After draft with Undo and Reset before Save. Stop preserves completed saves. |
| Metadata | Filename changes | Rename original WAV/BWF files while preserving extensions, split suffixes, catalog IDs and Popularity. Invalid names and collisions block Save. |
| Duplicates | <img src="docs/icons/duplicates.svg" width="24" height="24" alt="" /> Exact audio matching | Compare every decoded sample at the original sample rate and channel order, independently of metadata or lossless encoding/container differences. Split sets count as one sound. This does not use CLAP. |
| Duplicates | Compact review | Initially show at most 100 files: 50 groups with two copies each. Load further copies on demand, change group-page size or jump directly to a page. Full metadata remains expandable; selections persist across pages. |
| Duplicates | Keep newest by default | Preselect extra copies across all groups, retaining the newest verified modification date. Source-versioned dates are cached across launches; Reset to newest refreshes them. Split sets use their latest modified channel. Review or override choices before native confirmation and fresh audio verification. |
| Duplicates | Responsive Trash processing | Immediate busy feedback, elapsed time and per-stage counters cover preparation, confirmation, verification and moves. Send the next 100 selections or the full set; Cancel stops safely before further sounds. Only actually moved IDs leave the selection. One complete copy is retained; no permanent-delete fallback. |
| Duplicates | Resume and reconciliation | Cache completed comparisons and resume scans after restart. Reconcile catalog, waveform and similarity records after moves; interrupted cleanup is recoverable. A partial split move is reported for repair. |
| Online libraries | <img src="docs/icons/online.svg" width="24" height="24" alt="" /> Free sound libraries | Search free sound effects on the Internet through **Openverse, Wikimedia Commons, Archive.org, NASA and GBIF**, without configuring API credentials. Each sound's license applies. |
| Online libraries | Freesound | Access the free **Freesound** online sound library with a personal API key for search/HQ previews. Optional OAuth enables originals; credentials use local OS secure storage. Load up to 100 results per request and request further pages. Settings links to credential creation. |
| Online libraries | Library selection | Choose which free online sound library to search. The choice is remembered across restarts. **Search All Sources**, off by default, searches all available online libraries together; additional result pages can be loaded. |
| Online libraries | Preview and Spot | Download an online result into the shared waveform dock, then use regions, Varispeed or TCE, FX, mono summing and Prepare & Spot. A Local library is not required. Downloads support cancellation. |
| Online libraries | Attribution and caching | Show creator, source page, license and preview/original status; retain credits in transfer records. A 1 GiB cache has a 256 MiB per-file limit. Preview conversion does not restore original quality. |
| Interface | Compact workspace | Charcoal/OLED styling, maximized startup in Local, compact toolbar, adjustable preview dock and delayed hover help. |
| Interface | <img src="docs/icons/settings.svg" width="24" height="24" alt="" /> Settings feedback | Resumable update/analysis controls, explicit progress and errors, plus animated settings loading with elapsed time, read stages and Retry. |
| Interface | <img src="docs/icons/help.svg" width="24" height="24" alt="" /> Quick Help and About | In-app controls/shortcuts guide, version, contact, licenses and project credits. **External Integrations → MCP Server** is present but temporarily disabled. |

Example metadata query:

```text
(outdoor*, exterior, exterieur*, "ext") (walla*, voix*, audience*, crowd) -(light hum)
```

Commas mean OR; spaces mean AND. Bare words and trailing `*` match prefixes. Quotes match complete words or consecutive phrases. An excluded group such as `-(light hum)` rejects results containing both terms, in any order.

## Using FX

In 1.3.0, play a Local or Internet sound and click **PHAT** or **VERB** in the bottom bar to compare the processed sound with the original. PHAT adds compression and saturation before VERB. The FX badge turns blue for PHAT, copper for VERB and striped for both.

Use the arrow beside **VERB** to choose **SMALL** for a short room, **MED** for a narrow corridor or **LONG** for a long hall decay. Click VERB to enable it. The mix is fixed for each space. The app remembers the space and starts with both effects off. Mono stays mono and stereo keeps separate reflections unless you turn on Sum to Mono.

**Prepare & Spot** renders active effects into session media, including automatic macro sends and consecutive Spots. Originals stay intact. With VERB on, a waveform selection ends with its own reverb tail. Use a point cursor in Pro Tools to hear the full decay. For editable source handles, turn VERB off and enable **Export as Region**. Open **Quick Help → FX · PHAT & VERB** with **?** or **F1**.

## Reconnecting an external library

If a mounted drive appears offline, open **Browse Local Libraries**, click **Reconnect…** beside the existing library and select the original soundbank folder. Reopen that catalog to retain its Sync Points. Check **Settings → Similarity Engine** before rescanning. Matching signatures can be reused after a Mac remount. Changed or unavailable files may need attention.

## Screenshots

Slip Sound PT 1.3.0 on macOS. The main search view above shows the FX panel in the bottom bar.

Click a screenshot to view it at full size.

<table>
  <tr><th align="left">Audio similarity search with VERB enabled</th></tr>
  <tr><td align="center">
    <a href="docs/images/slip-sound-pt-similarity.png"><img src="docs/images/slip-sound-pt-similarity.png" alt="Whoosh similarity results with a stereo spectral display and VERB enabled" width="900" /></a>
  </td></tr>
</table>

<table>
  <tr><th align="left">Search macro editor</th></tr>
  <tr><td align="center">
    <a href="docs/images/slip-sound-pt-macro.png"><img src="docs/images/slip-sound-pt-macro.png" alt="Macro editor with shortcut, query, Clip Gain, color and automatic Spot region" width="420" /></a>
  </td></tr>
</table>

<table>
  <tr><th align="left">Batch metadata editing</th></tr>
  <tr><td align="center">
    <a href="docs/images/slip-sound-pt-batch-edit.png"><img src="docs/images/slip-sound-pt-batch-edit.png" alt="Batch metadata operations with a Before and After preview" width="860" /></a>
  </td></tr>
</table>

<table>
  <tr><th align="left">Similarity Engine settings while signature counts refresh</th></tr>
  <tr><td align="center">
    <a href="docs/images/slip-sound-pt-settings.png"><img src="docs/images/slip-sound-pt-settings.png" alt="Similarity Engine settings while signature counts refresh" width="720" /></a>
  </td></tr>
</table>

## Install and use

**Validated configuration:** Intel Mac, **macOS 12.7.6 Monterey**, **Pro Tools Ultimate 2024.3.1**. Other configurations are unvalidated; Windows/Linux build targets exist, but direct Pro Tools integration is validated on macOS Intel.

1. Download the [1.3.0 macOS Intel DMG](https://github.com/sebedard-creator/slip-sound-pt/releases/download/v1.3.0/Slip-Sound-PT-1.3.0-macOS-Intel.dmg). Quit the previous app, then copy **Slip Sound PT.app** to Applications. The app is ad hoc signed, not notarized; macOS may require **Open Anyway**.
2. Add a soundbank in **Browse Local Libraries** and complete its initial index. **Settings → Update Library** handles later changes. Settings is at the bottom right, between Loop Playback and Help; the **X beside the library name** closes the current library.
3. Open and save a Pro Tools session, stop transport, enable **Link Track and Edit Selection** and **Link Timeline and Edit Selection**, and select an audio track with a cursor or time selection.
4. Select a sound or region in SS and use **Prepare & Spot**. Allow macOS Automation when prompted.

CLAP analysis and waveform preparation are optional, explicitly started tasks. Metadata saves/renames modify originals; Duplicate Finder moves selected originals to Trash after confirmation. Installers contain no personal settings, catalogs or soundbank audio.

On macOS, use **Space** to play/pause, **F** or **⌘F** to focus search, **⌘I** to edit metadata, **⌘B** to Spot and **⌘,** to save a Sync Point. Standard text editing remains available; Windows/Linux use Ctrl where supported. Quick Help documents the complete shortcut set.

## Build from source

On an Intel Mac with Apple Command Line Tools and Python 3:

```bash
bash Build-Monterey.command
```

To update an existing build:

```bash
bash Update-Spot.command
```

Both scripts run checks and create a DMG in Downloads. See the [Monterey build guide](build/beta/MONTEREY.md), [processing notes](specs/processing.md) and [large-catalog notes](specs/large-catalogs.md). Third-party model/runtime credits are in [About](src/renderer/src/components/AboutPanel.tsx) and the [Similarity notice](resources/similarity-NOTICE.txt).

## License and origins

See the [VERB recordings and attribution](src/shared/verbIR/NOTICE.md) and [time-stretch notices](resources/time-stretch-NOTICE.txt).

Maintained for the Pro Tools workflow by **Sebastien Bedard** · [sebedard@gmail.com](mailto:sebedard@gmail.com).

Licensed under [GPL-3.0-or-later](LICENSE). Slip Sound PT is a **heavily modified fork** of the two projects below. Its interface, audio engine and Pro Tools workflow have been substantially redesigned and extended:

1. [GuillaumeAZ/codex-audit-technique-slip-sound-projet](https://github.com/GuillaumeAZ/codex-audit-technique-slip-sound-projet) — the direct parent fork.
2. [Stuyk/slip-sound](https://github.com/Stuyk/slip-sound) — the original application, from which that parent was forked.
