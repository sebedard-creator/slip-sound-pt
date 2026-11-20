# Slip Sound Seb

A local sound-effects library manager for fast searching, multichannel auditioning and direct Pro Tools placement on Intel Macs.

**Version 1.0.1 · Beta.** See [Releases](https://github.com/sebedard-creator/slip-sound-seb/releases) for available builds.

![Slip Sound Seb: local-library search, metadata columns and waveform audition](docs/images/slip-sound-seb.png)

## Library browsing and metadata

- **Large libraries.** Indexed SQLite catalogs and virtualized results support 600,000+ sounds. Initial indexing can be lengthy; later searches use the catalog.
- **Library management.** Add, open, reconnect or remove libraries through **File → Libraries**. Offline catalogs remain searchable; playback requires available media.
- **Incremental rescanning.** **Reindex Library** adds files and refreshes changed metadata, preserving existing records and Popularity.
- **Embedded metadata.** Read-only BWF, iXML, UCS, Soundminer SMED and legacy ID3 support extracts Description, Category, Library and Source. Categories use embedded metadata; source audio is not rewritten.
- **Split sources.** Complete, compatible `.L/.R` stereo and `.L/.R/.C/.LFE/.Ls/.Rs` 5.1 WAV sets appear as one sound, retaining channel order.

The charcoal interface displays sortable, resizable columns: **Channel, Description, Category, Library, Duration, Popularity, Source and Filename**. Double-click a boundary to fit loaded results. Duration uses `mm:ss`; Home and End reach the first and last match across all pages.

Library removal requires confirmation. Optional catalog deletion clears the index and Popularity while preserving audio files.

## Search

Search covers **Description, Category, Library, Source**, filenames and folders, with grouped boolean expressions:

```text
(outdoor*, exterior, exterieur*, "ext") passby
```

This requires `passby` and at least one alternative from the group.

| Syntax                                       | Meaning                                                    |
| -------------------------------------------- | ---------------------------------------------------------- |
| `car passby` or `car AND passby`             | Both terms are required, in any order.                     |
| `(crowd, audience)` or `(crowd OR audience)` | Either alternative can match.                              |
| `crowd*`                                     | Matches word beginnings, including `crowds` and `crowded`. |
| `"crowd"`                                    | Matches the complete word, excluding `crowds`.             |
| `"pass by"`                                  | Matches consecutive words in that order.                   |
| `passby NOT truck`                           | Requires the first term and excludes the second.           |

Bare words already match prefixes: `crowd` equals `crowd*`. Case and accents are ignored; wildcards work at word ends. Incomplete expressions show inline guidance.

Search runs automatically after four characters; **Enter** accepts shorter queries. **F** focuses search outside text fields; **⌘F / Ctrl+F** works throughout SS. New queries reset varispeed to 0%.

## Audition and waveforms

- **Multichannel display.** Up to eight separate waveform lanes, a vertically resizable dock, zoom and region selection.
- **Readable quiet sounds.** Visual normalization improves visibility without changing audio levels. Compact library overviews can be cached; zoom detail is generated on demand.
- **Long-file playback.** Windowed decoding starts playback without decoding the entire file. Initial digital silence is skipped; quiet attacks, internal pauses and manual seeks are preserved.
- **Controlled autoplay.** Browsing can autoplay. Waveform selection pauses playback; Play or Space auditions it explicitly. Multiple selection does not autoplay.
- **Live controls.** Volume: **0–200%**, default 100%. Varispeed: **−99% to +100%**, normal speed 0%. **Option-click** resets either slider. Preview volume affects listening only.
- **Sum to Mono.** Averages every channel, including LFE, with `1/N` gain. Varispeed and mono summing apply to audition, Pro Tools delivery and MCP exports.

## Pro Tools delivery

**Prepare & Spot** sends a sound or region to the selected track and edit position in the active saved session. Persistent WAVs match the session's sample rate and bit depth and go directly into **Audio Files**.

- **Handles and fill.** Full processed media remains available for extending handles. A Pro Tools time selection limits the visible region; short clips stop at their end without repetition or padding.
- **Track-aware channels.** Matching multichannel tracks receive interleaved WAVs. Mono tracks receive stereo as `.L` then `.R`, or polyphonic channels as `_CH01`, `_CH02`, etc., overlaid at the same insertion. Sum to Mono delivers one averaged file instead.
- **Smart transfer.** Identical sources and processing reuse verified media, with one stable base UID across interleaved/split representations. Content checks protect against same-name/same-size mismatches and accept Pro Tools metadata additions without duplicating unchanged audio.
- **Progress and cancellation.** Progress and Cancel cover preparation before handoff. Target checks protect placement; verify uncertain results in Pro Tools before retrying.
- **Usage tracking.** Each confirmed Spot increments local **Popularity** once, preserved across restarts and rescans. Successfully sent rows stay highlighted until SS restarts.

Generated names follow `Description_Category_Library_Source`, with a **150-character total limit** including processing/channel suffixes, ID and extension. Truncation prioritizes Source, Description, Library, then Category. Missing fields are omitted; the original filename stem is the fallback.

## Install and get started

**Validated:** Intel Mac, macOS **12.7.6 Monterey**, Pro Tools Ultimate **2024.3.1**. Other configurations remain unvalidated.

1. Copy **Slip Sound Beta.app** from the Intel DMG into Applications; updates retain the existing bundle identity.
2. Open **File → Libraries**, add a media folder and let the initial index complete.
3. In a saved Pro Tools session, stop transport, enable **Link Track and Edit Selection** and **Link Timeline and Edit Selection**, select one track and set the edit cursor or time selection.
4. Select a sound or region in SS and click **Prepare & Spot**. Allow macOS automation when prompted.

Builds are ad hoc signed, not notarized; macOS may require **Open** or **Open Anyway**. Installers include no personal catalogs, settings or sounds. Updates retain existing application data.

## Optional integrations

**Free Web** searches Openverse and Wikimedia Commons. The optional local **MCP server**, disabled by default, exposes library search, metadata and WAV/OGG export. Local indexing and audition work independently of these integrations.

## Build from source

On the Intel Mac, install Apple's Command Line Tools and Python 3, then run:

```bash
bash Build-Monterey.command
```

The script prepares the toolchain, builds FFmpeg, runs checks and creates a DMG in `~/Downloads`. Downloads require internet access. See the [Monterey guide](build/beta/MONTEREY.md) for toolchain setup and [large-catalog notes](specs/large-catalogs.md) for indexing details.

## License and origins

Licensed under **GPL-3.0-or-later**. See [LICENSE](LICENSE).

Slip Sound Seb is maintained as an independent public repository. Its development builds on two projects:

1. **[GuillaumeAZ/codex-audit-technique-slip-sound-projet](https://github.com/GuillaumeAZ/codex-audit-technique-slip-sound-projet)** — the direct parent fork, including local catalogs, metadata indexing and Pro Tools transfer groundwork.
2. **[Stuyk/slip-sound](https://github.com/Stuyk/slip-sound)** — the original Slip Sound application, from which GuillaumeAZ's project was forked.
