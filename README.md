# Slip Sound Seb

A desktop audio-library manager focused on macOS Monterey Intel and Pro Tools workflows.

This project derives from [GuillaumeAZ/codex-audit-technique-slip-sound-projet](https://github.com/GuillaumeAZ/codex-audit-technique-slip-sound-projet), itself a fork of [Stuyk/slip-sound](https://github.com/Stuyk/slip-sound). It is maintained here as an independent public repository. The sections below distinguish inherited features from this project's additions.

## Inherited from Slip Sound

- Audio-library search, categories, folder browsing and favorites.
- Waveform playback, region selection, slicing and seamless loops.
- Non-destructive effects, presets, batch WAV/OGG export and drag-and-drop transfers.
- An optional local MCP server, disabled by default.

## Inherited from GuillaumeAZ's fork

- Local SQLite catalogs that remain searchable when their media drive is offline, with reconnection and incremental rescanning.
- BWF, iXML and UCS metadata, with filters for category ID, project, scene and sample rate.
- Projects linking a library, export settings, destination folder and Pro Tools session.
- Three-band EQ with high-pass/low-pass options, plus prepared Pro Tools WAV transfers with multichannel handling and optional BWF timestamps.
- Optional sound searches through Openverse and Wikimedia Commons.

Library indexing and playback use local files. Web searches contact the selected provider.

## New in Slip Sound Seb

Compared with the GuillaumeAZ codebase, this fork adds:

- **Direct Spot for Pro Tools Ultimate 2024.3.1 on Mac.** Send a full sound, selected region or processed result to the selected audio track at the edit insertion, using PTSL 3 and the legacy macOS Spot protocol.
- **Persistent Spot media.** Prepared WAVs stay in the session's `Audio Files` folder rather than a temporary directory.
- **Target checks.** Session format, track selection and cursor position are checked before placement and rechecked after the macOS automation permission prompt. An uncertain placement is not retried automatically.
- **A dedicated Monterey Intel build.** Pinned Electron 39, locally compiled FFmpeg, bundled source archives, SHA-256 checks and native packaging checks produce a DMG for the validated system.

## Validated configuration

**Intel Mac running macOS 12.7.6 with Pro Tools Ultimate 2024.3.1.** Other configurations have not been validated for this fork.

Baseline release: **[1.0.0](https://github.com/sebedard-creator/slip-sound-seb/releases/tag/v1.0.0)**.

## Install

Download the Intel DMG from the release page, open it and drag **Slip Sound Beta.app** into Applications. The existing bundle identity is retained for compatibility with earlier installations.

The image contains no personal settings, projects, catalogs or audio libraries. New users start with an empty profile; existing users keep the settings already stored on their Mac. This baseline is ad hoc signed and is not notarized; macOS may require approval through **Open** or **Open Anyway** on first launch.

## Build on the Mac

Install Apple's Command Line Tools and ensure Python 3 is available. From the repository root, run:

```bash
bash Build-Monterey.command
```

The script installs a local Node 22 toolchain, builds FFmpeg and runs checks. It creates a DMG containing **Slip Sound Beta.app** in `~/Downloads`. Internet access is required for dependency downloads.

Build details and the existing-build update procedure are documented in the [Monterey guide](build/beta/MONTEREY.md) (French).

## Direct Spot workflow

1. Open a saved Pro Tools session and stop the transport.
2. Enable **Link Track and Edit Selection** and **Link Timeline and Edit Selection**.
3. Select one compatible audio track and place a single edit cursor.
4. In Slip Sound, select a sound or region and click **Prepare & Spot**. Allow control of Pro Tools when macOS prompts.

If placement status is uncertain, check the timeline and Clip List before sending the same sound again. Manual WAV export and drag-and-drop remain available.

## License and credits

**GPL-3.0-or-later**. See [LICENSE](LICENSE). Original work by Stuyk, extended by GuillaumeAZ and maintained in this fork by sebedard-creator.
