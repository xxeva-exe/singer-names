# Singer Names (Oto TTML) for Mornye

Mornye post-processing extension. After a track downloads, it writes a
`.ttml` sidecar next to the audio file with per-line singer names as
small 60% lines immediately before each lead line — the format Oto
renders small above the lyric, disappearing with the line.

- Timed word-synced lyrics: LyricsDB free public API (lyricsdb.kollod.dev)
- Singer names: colorcodedlyrics -> anri-knrb -> kgasa -> Genius
  (same chain as the Termux `singer` script), aligned to the timed
  lines with the same DP alignment
- Romanization track included when LyricsDB provides it; Chinese
  translation excluded (English-only rule)
- Never fails a download: no lyrics / no singer source / write error
  all return success, sidecar simply skipped or written without names

## Limits

- **SAF downloads**: when Mornye's download folder is a SAF tree, the
  hook receives a temp copy of the file and only the single returned
  file is published back — a sidecar written next to the temp file is
  lost. Sidecar works when the download folder is a real path
  (granted download directory).
- Singer data exists mostly for K-pop/group songs; solo tracks get a
  plain sidecar without names.
- 30s hook timeout: chain stops at the first source that aligns well.
- `fetchLyrics` returns null on purpose — the extension declares
  `lyrics_provider` only because Mornye requires one of the three
  provider types; post-processing is the actual feature.

Settings: name on every line (default: only on singer change),
include romanization (default on).
