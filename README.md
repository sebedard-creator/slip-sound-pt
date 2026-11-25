# Slip Sound PT

A sound-effects library manager for audio post-production: search local soundbanks, audition multichannel audio, edit WAV/BWF metadata and spot sounds directly into Pro Tools.

**Version 1.1.0** · [Download for macOS Intel](https://github.com/sebedard-creator/slip-sound-pt/releases/tag/v1.1.0) · [Changelog](CHANGELOG.md)

![Local library search, metadata columns and stereo waveform preview](docs/images/slip-sound-pt-library.png)

## Local libraries and search

- Indexed SQLite catalogs and virtualized results, used with **620,000+ sounds**. Incremental reindexing preserves existing records and Popularity.
- Description, Category, Library and Source from BWF, iXML, UCS, Soundminer SMED and legacy ID3 metadata. Categories come from the files.
- Sortable, resizable columns; double-click a boundary to fit loaded results. Mono, Stereo and Poly filters, continuous scrolling and complete Home/End navigation.
- Compatible stereo and 5.1 split WAV sets appear as one sound. Offline catalogs remain searchable; source media is required for playback and editing.

Search covers metadata, filenames and folders, ignoring case and accents. Automatic search starts after four characters; **Enter** accepts shorter queries.

```text
(outdoor*, exterior, exterieur*, "ext") (walla*, voix*, audience*, crowd)
```

Spaces or `AND` require both terms; commas or `OR` match alternatives. Parentheses group expressions. Bare words and trailing `*` match prefixes; quotes match complete words or consecutive phrases. `-` or `NOT` excludes terms and groups: `roomtone -(light hum)` excludes results containing both words, in any order.

## Audition and waveforms

- Up to **eight separate waveform lanes**, normalized overviews, horizontal zoom, a resizable dock and vertical display gain for quiet detail. Visual gain does not change the audio.
- Windowed decoding for long files and automatic initial digital-silence skipping, preserving quiet attacks and internal pauses.
- Auto-play while browsing or clicking a waveform. Dragging selects a region without starting playback; selected regions and multiple selections suppress browsing autoplay.
- **Volume:** 0–200%, listening only. **Varispeed:** −99% to +100%, applied live and to delivered audio. Option-click resets either slider; new searches reset varispeed.
- **Sum to Mono** averages every channel with `1/N` gain. Compact waveform overviews can be prepared and cached.

## Metadata editing

**⌘I / Ctrl+I**, or the result's context menu, opens the single-sound editor or **Batch Edit Metadata** for multiple selections.

Edit Description, Category, Library and Source in WAV/BWF files, including split members. Batch tools provide Set, Append/Prepend, field Copy, fixed-width numbering and character removal. Filename edits rename originals while preserving extensions, split suffixes, catalog IDs and Popularity.

Each **OK** updates a **Before / After** draft. Undo and Reset affect the draft; **Save** writes the originals, preserves audio samples and refreshes the index. Invalid values and naming collisions block Save. Stop finishes the current sound; completed saves remain applied.

![Batch metadata tools with a paged Before and After preview](docs/images/slip-sound-pt-batch-edit.png)

## Prepare & Spot

**Prepare & Spot** — **⌘B / Ctrl+B** — sends a sound or waveform region to the selected Pro Tools track and edit position. Media matches the session's sample rate and bit depth and goes directly into **Audio Files**.

- **Handles or trimmed media.** Export as Region retains full processed media and editable handles by default. Disable it to create a selection-only WAV with a distinct identity.
- **Selection fill.** A Pro Tools time selection limits the placed region. Short sounds stop at their end without repetition or padding.
- **Channel-aware delivery.** Matching multichannel tracks receive interleaved media. Mono tracks receive stereo `.L/.R` or numbered poly channels stacked at the same position; Sum to Mono sends one averaged WAV.
- **Verified Smart Transfer.** Reuse is based on content verification. Interleaved/split representations share a stable base UID; one hidden `.slip-sound` folder holds the transfer registry.
- **Progress and usage.** Cancel preparation before handoff. Confirmed Spots increment persistent Popularity and mark sent rows until restart. Check uncertain placements in Pro Tools before retrying.

Generated filenames use Description, Category, Library and Source, with a **150-character total limit** including ID, processing/channel suffixes and extension.

## Install and start

**Tested:** Intel Mac, macOS **12.7.6 Monterey**, Pro Tools Ultimate **2024.3.1**. Other configurations are unvalidated.

1. Download the [1.1.0 Intel DMG](https://github.com/sebedard-creator/slip-sound-pt/releases/tag/v1.1.0) and copy **Slip Sound PT.app** into Applications. Quit the previous application first.
2. Add a soundbank in **Browse Local Libraries** and complete the initial index. **File → Close Library** returns to the library manager.
3. In a saved Pro Tools session, stop transport, enable **Link Track and Edit Selection** and **Link Timeline and Edit Selection**, then select one audio track and a cursor or time selection.
4. Select a sound and use **Prepare & Spot**. Allow macOS Automation when prompted.

The app is ad hoc signed and not notarized; macOS may require **Open Anyway**. Installers contain no personal libraries, settings or audio. Upgrading from Slip Sound Beta preserves existing data and requires no reindex for the rename. Removing a library requires confirmation; optional catalog deletion never deletes source audio.

**Quick Help**, beside Auto-play, documents controls and shortcuts. **Internet** searches Openverse and Wikimedia Commons. The optional **MCP server**, disabled by default, provides library search, metadata lookup and WAV/OGG export.

## Build from source

On an Intel Mac with Apple's Command Line Tools and Python 3:

```bash
bash Build-Monterey.command
```

Use `bash Update-Spot.command` to reuse an existing build and FFmpeg. Both scripts run checks and generate a DMG in Downloads. See the [Monterey guide](build/beta/MONTEREY.md), [processing notes](specs/processing.md) and [large-catalog notes](specs/large-catalogs.md).

## License and lineage

Licensed under [GPL-3.0-or-later](LICENSE). This independent project builds on:

1. [GuillaumeAZ/codex-audit-technique-slip-sound-projet](https://github.com/GuillaumeAZ/codex-audit-technique-slip-sound-projet) — the direct parent fork.
2. [Stuyk/slip-sound](https://github.com/Stuyk/slip-sound) — the original application, from which the parent project was forked.
