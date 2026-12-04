# Changelog

All notable changes to this project are documented here.

## v0.4.0 — 2026-12-04

### Added

- rotate multiple quota groups one at a time in the top bar (`rotate-pools`, `rotation-interval` 3/5/10/15s), showing a `Codex` prefix and compact page indicator (`1/N`), pausing on hover or open popup menu, and pre-allocating hidden `St.Label` actors for zero-GC rotation ticks
- add optional local Antigravity (AGY) status-line quota export and reader (`lib/agy-statusline.js`, `lib/agy-quota-reader.js`), grouping `5h` and `weekly` windows into single pools (`AGY 3p`, `AGY Gemini`) while keeping standalone buckets independent
- add independent daily scheduled auto-refresh pause windows for Codex and AGY (`codex-pause-*`, `agy-pause-*`, defaulting to `22:00`–`08:30` local time)
- show distinct Codex and AGY icons in the popup menu (`icons/codex.svg`, `icons/agy.svg`)

### Changed

- replace the ChatGPT knot artwork with an independent dual-arc quota logo (`icons/quota-mark.svg`, `icons/logo.svg`, `icons/logo-dark.svg`, and `docs/branding/` assets)
- update source installation, GitHub Release packaging, READMEs, unit tests, and headless GNOME smoke tests for AGY grouping, pool rotation, and the new icons

## v0.3.3 — 2026-10-26

### Fixed

- parse session transcripts in one extension-owned GJS child process, keeping the append/index cache outside GNOME Shell and terminating the child on cancellation or disable
- prevent large session histories from repeatedly timing out inside Shell while only an obsolete response-log snapshot remains visible
- identify the actual source and update age of each quota window, including mixed log/session results
- cover child reuse, timeout/restart, cleanup, and a GNOME panel fixture with about 160 MB of transcripts plus stale log quotas

### Desktop stability

- reuse panel labels and popup rows across refreshes; update text/classes only when changed and cap visible pool/window counts and label length
- bound worker replies to 16 KiB, validate quota summaries, and give the worker its own read deadline
- retry failing sources independently with 60–300 second exponential backoff; avoid automatic catch-up scans after slow refreshes
- remove unsupported Shell stylesheet properties and use explicit icon background dimensions
- stage/schema-check source installs before disabling the old extension, restore old files on replacement failure, and require a fresh login before enabling
- add UI allocation/lifecycle, worker protocol, backoff, and installer rollback regressions; strengthen GNOME smoke testing with actor reuse, repeated disable/enable, error checks, and isolated runtime/display settings
- document the incident risk path, verification limits, and recovery procedure

## v0.3.2 — 2026-10-20

### Fixed

- bound each local quota source read to 30 seconds so a missing asynchronous callback cannot leave the panel at `--` indefinitely; keep successful source data and allow subsequent refreshes to retry
- release pending refreshes on cancellation even when a source never returns
- avoid indefinite session-reader waits when GNOME Shell redraws keep the main loop busy; yield with a short default-priority timer instead of a low-priority idle callback
- add a regression fixture that keeps redraw work continuously ready and verifies the quota refresh still completes
- require the GNOME smoke test to verify rendered quota percentages as well as the ACTIVE state

## v0.3.1 — 2026-10-11

### Fixed

- keep valid quota percentages visible when reset metadata is unknown
- merge response-log and session data independently for each quota window
- compare quota event timestamps across recent transcripts instead of stopping at the first complete snapshot
- extract only recognized quota fields inside SQLite, independent of header order and unrelated delimiter headers
- recover earlier valid windows and independent pools from up to 64 recent response-log rows
- report SQLite exit failures and session permission errors distinctly from missing quota data
- bound SQLite queries to 15 seconds and terminate them on extension cancellation
- retain the previous snapshot on read failure and show a diagnostic state in the popup

### Performance

- read session JSONL in 64 KiB chunks with main-loop yields and bounded line buffers
- parse only appended bytes on subsequent refreshes, including partial lines and split UTF-8 characters
- cache directory metadata with local change notifications and cancel watchers on disable

### Validation and packaging

- add GJS/SQLite regression fixtures for timestamp selection, partial-window merges, streaming, source failures, timeouts, and cancellation
- preserve GNOME smoke-test diagnostics on failure and isolate its quota fixture
- include compiled GSettings schemas in GitHub Release packages
- expose the release version in extension metadata

## v0.3.0 — 2026-09-09

### Added

- prefer quota response headers already persisted by Codex in local `logs_*.sqlite`
- keep independent quota pools separate in both the top bar and popup (for example normal Codex and GPT Reserve)
- session JSONL remains an automatic fallback when the local response log is unavailable
- end-to-end SQLite + session reader fixture in CI

### Changed

- font-size setting now uses a numeric `SpinRow` instead of a crowded dropdown
- configurable top-bar font size range is now 12–32 px
- SQLite access uses a fixed `sqlite3 -readonly` query through async `Gio.Subprocess`
- response-log SQL returns only the quota-header slice, excluding unrelated headers such as cookies from the GJS process

### Notes

- the Codex desktop UI can still be slightly ahead of the newest locally persisted response-log record; the extension will not use credentials, app-server RPC, browser state, or its own backend request to eliminate that local-persistence lag

## v0.2.3 — 2026-09-09

### Fixed

- ignore Luna Reserve allowance records (`base_model_inference` / `gpt-reserve`) when calculating the normal Codex 5-hour and weekly quota
- report the timestamp of the latest normal Codex quota snapshot instead of the latest unrelated reserve allowance event
- stop displaying stale quota percentages after their reset timestamp has already passed

## v0.2.2 — 2026-09-08

### Fixed

- stop reading recent session files as soon as both Codex quota windows are found, avoiding unnecessary cold-start parsing of hundreds of megabytes of JSONL data
- substantially reduce first-refresh latency and peak memory on large Codex histories

### Changed

- extend configurable top-bar font size from 12–16 px to 12–22 px

## v0.2.1 — 2026-09-07

First public-release candidate.

### Added

- Codex 5-hour and weekly quota in the GNOME top bar
- local-session-only data source (`~/.codex/sessions/**/*.jsonl`)
- reset times and snapshot freshness in the popup
- configurable Left/Right panel position
- configurable 12–16 px panel font size
- configurable 15/30/60/120 second local refresh interval
- native GNOME/Adwaita preferences
- manual local refresh action
- isolated nested GNOME Shell smoke test
- privacy/network regression tests
- synchronous-shell-I/O regression test
- public UUID: `codex-local-status-bar@vdeng-ai.github.io`
- migration from the early `codex-local-status-bar@vdeng.local` development UUID

### Changed

- local session scanning and file reads now use async Gio APIs
- runtime refreshes are de-duplicated while an async scan is in flight
- GitHub/EGO release metadata and documentation prepared for public distribution

## v0.2.0 — 2026-09-07

- added Codex-style panel icon
- added panel position and refresh interval preferences
- added GSettings schema and preferences window

## v0.1.1 — 2026-09-07

- simplified GNOME indicator lifecycle by directly instantiating `PanelMenu.Button`
- added nested GNOME Shell smoke testing

## v0.1.0 — 2026-09-07

- initial local-only proof of concept
