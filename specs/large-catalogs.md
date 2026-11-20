# Large-catalog preparation and runtime

## Target and tradeoff

Target: at least 600,000 library records, with source audio on an external hard disk and 32 GB RAM on the Intel Monterey Mac. Catalog databases remain in the application's local user-data folder. Metadata/index preparation can take substantially longer so normal searches and sorts stay responsive. Source audio, waveform preparation and media SHA-256 verification are separate operations.

Existing catalogs upgrade transactionally on a background worker. Manual categories, Popularity, source paths and audio files are preserved. WAL and the existing durability setting remain in force. No automatic VACUUM or destructive rebuild is performed.

## Database changes

Description, Library and Source have materialized SQLite sort fields maintained by insert/update triggers, with an initial backfill. Each visible sort has covering direction-specific indexes and stable filename/ID ties. NULL values stay last without an unindexed IS NULL sort expression. Old folder backfills use bounded ID pages.

FTS5 retains Unicode tokenization and adds two- and three-character prefix indexes. Completed scans compact FTS segments and update planner statistics. Active searches materialize only matching document IDs into a connection-local temporary integer table. That table is reused for the same query/data version, avoiding repeated prefix searches per candidate. Common searches can walk the ordered index and stop at the first page; selective searches sort only their matches. Unfiltered counts read FTS directly.

Read workers retain their connections and bounded statement/summary caches. Each operation has one running request and only its latest queued replacement; selection/count work does not queue ahead of interactive pages. Read transactions maintain a consistent view. Rollback, external writes and catalog changes invalidate cached results. Opening a different catalog closes its old readers.

## Search expressions

The shared query compiler translates grouped boolean expressions into a controlled, parameter-bound FTS5 MATCH expression. Parentheses group terms, commas and OR select alternatives, spaces and AND require both, and NOT excludes a term/group after a positive term. AND binds before OR. Quoted text matches complete indexed words or consecutive words in order; an optional trailing star outside the quote prefixes its last word. Bare words retain the existing prefix behavior. Case, accents and punctuation tokenization follow the existing search normalization and index.

For example, `(outdoor*, exterior, exterieur*, "ext") passby` requires passby and at least one of the grouped alternatives; the quoted ext does not match exterior or extra. Prefix wildcards work only at the end of a word, preserving indexed execution rather than scanning all metadata for arbitrary substrings. Literal AND/OR/NOT words can be quoted.

The same compiled expression drives result pages, counts, sort/filter queries and cursor-based selection, retaining existing match-ID and worker caches. No catalog schema, index or metadata migration is needed. Query text is bounded to 4096 characters, 128 searchable words and 16 nested groups. During typing, incomplete quotes/groups or invalid operators show an inline explanation and do not issue a search. Four-character automatic search and shorter manual Enter searches remain supported for complete expressions.

## UI and bulk selection

The table mounts only visible 20px rows plus overscan, while preserving absolute selection indices, striping and column alignment. Result cells use 15px native system text with an 18px line height; the top menu and column headers retain their existing size. Row geometry and keyboard navigation share the same row-height constant. Auto-fit measures loaded result text with the actual result font without cloning every result row into the DOM. Channel and Popularity can shrink to 20px; their compact headers show C/P without ellipses or sort-arrow space. Full names remain available to accessibility tools and hover text, and auto-fit restores the full title. Narrow widths persist between launches.

UI pages include only metadata needed by the table; full metadata remain available through detail/library APIs.

Each SQL/IPC page is limited to 1,000 rows. Select All uses stable ID cursors and lightweight action records instead of one unbounded result containing every metadata blob. It still selects all matching files. Selection progress appears in the existing status bar and Escape cancels it. The complete selected-path map remains proportional to the number selected; virtualized display does not mean an unlimited zero-memory selection.

## Synthetic measurement, 2026-11-18

600,000 generated records on a local Windows temporary disk, Node 24.15.0. The old and optimized query implementations ran against the same catalog; all sampled result IDs matched. Values below are medians of three runs, so the first cache-building cost is listed separately.

| Query: first 100 results | Previous | Optimized |
| --- | ---: | ---: |
| Filename | 2.88 ms | 1.77 ms |
| Description | 1,434.65 ms | 1.36 ms |
| Library | 1,348.50 ms | 1.61 ms |
| Source | 1,403.21 ms | 1.50 ms |
| Popularity | 673.01 ms | 1.28 ms |
| Broad text search | 764.53 ms | 1.73 ms |
| Rare text search | 0.35 ms | 0.17 ms |
| Broad text plus rare project | 738.97 ms | 0.71 ms |

The first broad text query took 176.94 ms to build its match-ID cache; the first rare-project query took 150.33 ms. Counting all 600,000 common-term matches went from 709.45 to 68.76 ms. A lightweight cursor scan of all 600,000 selection records took 6.4 seconds in the database process, excluding renderer IPC and selected-map construction.

The prepared database was 1,043.1 MiB versus 468.1 MiB for the earlier sample. Its one-time upgrade took about 122 seconds in this run. Integrity check returned ok, and record IDs and aggregate Popularity were unchanged. The synthetic database was removed after measurement.

Browser stress checking with 600,000 supplied result records mounted 35–37 rows, reached the final record correctly and returned to the beginning. The real compiled worker passed preparation, persistent reads, rollback invalidation, external-write refresh and compact selection checks.

These results do not measure the Mac, external-HDD file enumeration, audio decoding, initial metadata extraction, SHA-256 media verification or a real Pro Tools session. Validate the complete workflow on the target machine before treating these figures as production guarantees.
