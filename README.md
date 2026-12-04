<img src="icons/logo.svg" width="96" height="96" alt="Codex Local Status Bar project logo">

# Codex Local Status Bar

> A lightweight GNOME Shell extension that shows local Codex and optional Antigravity (AGY) quota snapshots in the top bar.

[简体中文](README.zh-CN.md)

![GNOME Shell](https://img.shields.io/badge/GNOME%20Shell-46--50-4A86CF?logo=gnome&logoColor=white)
![Ubuntu](https://img.shields.io/badge/Ubuntu-24.04%20tested-E95420?logo=ubuntu&logoColor=white)
![GJS](https://img.shields.io/badge/GJS-ESM-F7DF1E?logo=javascript&logoColor=111)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/vdeng-ai/codex-local-status-bar?display_name=tag)](https://github.com/vdeng-ai/codex-local-status-bar/releases)

```text
[Quota mark]  Codex 5h 88% / 7d 83% 1/2
```

Codex Local Status Bar is designed for people who use the Codex CLI or Codex desktop tooling on GNOME and want a small, always-visible quota indicator without another account integration or background API client.

It keeps independent allowance pools separate. When multiple pools are detected (such as Codex and GPT/Luna Reserve), the top bar rotates through one group at a time by default—pausing while hovered or when the popup menu is open—or can display all pools side by side.

## Highlights

- **Multiple independent quota pools** in the GNOME top bar (rotates one group at a time when multiple pools exist, or displays them side by side)
- Shows **remaining percentage**, reset time, and freshness of each local snapshot
- Prefers Codex response headers already recorded in `~/.codex/logs_*.sqlite`
- Falls back to `~/.codex/sessions/**/*.jsonl` (or `$CODEX_HOME/sessions`)
- Reads session history in an extension-owned GJS child process with an incremental cache, keeping transcript parsing outside the Shell process
- Does **not** read `~/.codex/auth.json`
- Does **not** handle access tokens, refresh tokens, cookies, or API keys
- Does **not** call OpenAI, ChatGPT, or any third-party endpoint
- Chunked async Gio reads and incremental parsing to keep GNOME Shell responsive
- Directory change notifications avoid rescanning unchanged history
- Merges each quota window by event timestamp; unknown reset times remain visible
- Popup distinguishes unavailable snapshots, source failures, and successful fallback reads
- Configurable **Left / Right** panel position
- Configurable **12–32 px** quota font size with a numeric stepper
- Configurable **pool rotation** (`rotate-pools`) and **3 / 5 / 10 / 15 second** rotation interval; pauses automatically on hover or while the popup menu is open
- Configurable **15 / 30 / 60 / 120 second** local refresh interval
- Independent pause schedules for Codex and AGY
- Manual **Refresh local data** action
- Native GNOME/Adwaita preferences window
- No telemetry, analytics, independent daemon, or Node runtime; the GJS child exits when the extension is disabled, and `sqlite3` is optional and used read-only for local response-log data

## Why local Codex data?

Recent Codex builds expose the freshest quota information in response headers that are also written into Codex's local `logs_*.sqlite` database. Older/session-level snapshots are still available in JSONL transcripts. The extension uses both without creating its own network request.

```text
~/.codex/logs_*.sqlite ── read-only sqlite3 ──┐
                                             ├─ quota-pool parser ── GNOME top bar
~/.codex/sessions/**/*.jsonl ─ GJS child + append cache ┘
```

That means the extension does not need to reuse your Codex login session, refresh OAuth tokens, or poll a private backend endpoint.

| Approach | Codex Local Status Bar |
| --- | --- |
| Reads local response-log headers | ✅ |
| Reads local session snapshots | ✅ fallback |
| Reads `auth.json` | ❌ |
| OAuth/token refresh | ❌ |
| OpenAI backend polling | ❌ |
| Third-party server | ❌ |
| Telemetry | ❌ |

Codex values change after the client persists newer quota information. The local response log is usually fresher than session JSONL, but the Codex App UI can still be slightly ahead when it has in-memory/background state that has not yet been persisted. The popup shows each pool's update age so that lag is visible rather than hidden.

## Optional AGY quota

After installing the extension, merge the following block into `~/.gemini/antigravity-cli/settings.json` and start `agy` normally. The path works for a per-user GNOME extension installation. If you already use a custom status line, pass the same stdin JSON to both scripts. [Antigravity status line documentation](https://antigravity.google/docs/cli/statusline/)

```json
{
  "statusLine": {
    "type": "command",
    "command": "gjs -m \"${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/codex-local-status-bar@vdeng-ai.github.io/lib/agy-statusline.js\"",
    "stack_with_default": true
  }
}
```

The exporter writes quota data to `${XDG_CACHE_HOME:-$HOME/.cache}/codex-local-status-bar/agy-quota.json`. The extension reads this file at most once every 15 minutes automatically. It keeps displaying the last snapshot after you close `agy` and marks values pending an update after their reset time.

To disable capture, remove the exporter from `statusLine`. To hide the previous snapshot, delete the cache file and use **Refresh local data**.

## Interface

### Top bar

When a single pool is present:

```text
[icon] 5h 88% / 7d 83%
```

When multiple pools are present and **Rotate quota pools** is enabled (default), the top bar shows one pool at a time with a compact page indicator (`1/2`, `2/2`) and pauses rotation while hovered or while the popup menu is open:

```text
[icon] Codex 5h 88% / 7d 83% 1/2
```

When **Rotate quota pools** is turned off, all pools are shown side by side:

```text
[icon] 5h 88% / 7d 83% | Reserve 7d 100%
```

Remaining quota is color coded:

- green: 70–100%
- yellow: 30–69%
- red: below 30%

### Popup

Click the indicator to see:

- each detected quota pool separately, prefixed with its Codex (OpenAI) or Antigravity (AGY) icon in the popup header (redundant `AGY ` text prefix is omitted in popup titles while preserved in the top bar)
- every pool's window percentages and reset times
- age of each pool's newest local snapshot
- whether the value came from the local response log or session fallback
- current local refresh interval
- **Refresh local data**
- **Settings…**

### Preferences

Settings are applied live:

- **Panel position:** Left / Right
- **Font size:** 12–32 px, adjusted with a numeric stepper
- **Rotate quota pools:** Enabled / Disabled (when disabled, shows all pools side by side separated by `|`)
- **Rotation interval:** 3 / 5 / 10 / 15 seconds (active when pool rotation is enabled)
- **Codex refresh interval:** 15 / 30 / 60 / 120 seconds
- **Pause automatic refresh:** separate switches and `From` / `Until` times for Codex and AGY. Both default to **22:00–08:30** in the GNOME local time zone. Enter times in `HH:MM` format. The start is inclusive, the end is exclusive, and matching times define an empty pause. **Refresh local data** works during either pause.

Default values are Right, 14 px, Rotate quota pools enabled, 5 seconds rotation interval, and 30 seconds refresh interval.

## Requirements

- GNOME Shell 46–50
- `gjs` command with GioUnix support (provided by Ubuntu 24.04's GJS/GLib packages)
- Ubuntu 24.04 is the primary tested environment
- Codex CLI / Codex app for Codex quota, or Antigravity CLI with the optional status line configured for AGY quota
- `sqlite3` is recommended for the freshest `logs_*.sqlite` source; session JSONL remains the automatic fallback

This project is actively tested on **Ubuntu 24.04 / GNOME Shell 46**. Shell versions 47–50 are declared compatible; reports and fixes from users on those versions are welcome.

Check your environment:

```bash
gnome-shell --version
command -v sqlite3
find ~/.codex -maxdepth 1 -type f -name 'logs_*.sqlite' -print
find ~/.codex/sessions -type f -name '*.jsonl' | head
```

## Installation

### GitHub Release

Download the latest `*.shell-extension.zip` from [Releases](https://github.com/vdeng-ai/codex-local-status-bar/releases), then install it:

```bash
gnome-extensions disable codex-local-status-bar@vdeng-ai.github.io
gnome-extensions install --force \
  codex-local-status-bar@vdeng-ai.github.io.shell-extension.zip
```

Log out and back in, then enable it if necessary:

```bash
gnome-extensions enable codex-local-status-bar@vdeng-ai.github.io
```

Open preferences:

```bash
gnome-extensions prefs codex-local-status-bar@vdeng-ai.github.io
```

### From source

```bash
git clone https://github.com/vdeng-ai/codex-local-status-bar.git
cd codex-local-status-bar
bash install.sh
```

The installer stages and validates the package before disabling the old version, and leaves the extension disabled. Save your work, log out and back in, then run the enable command above. Disable/enable alone does not reliably reload cached JavaScript modules.

> On GNOME 46+, this project intentionally recommends logging out/in instead of `Alt+F2 → r`. In-place Shell restarts can hang when several third-party extensions are loaded.

## Desktop stability

Periodic refreshes reuse panel/menu actors and update text or colors only when changed. Session parsing stays in a child process with a 30-second deadline and a 16 KiB quota-only response limit. Failing sources retry independently after 60, 120, 240, then 300 seconds; manual refresh respects this cooldown. Slow automatic refreshes do not queue catch-up scans. The UI is capped at eight pools and two windows per pool.

See [desktop safety and recovery notes (中文)](docs/desktop-safety.zh-CN.md) for the incident context, limits, and regression procedure. These safeguards reduce extension workload; they do not repair an underlying GNOME/GJS defect.

## Upgrade from the pre-release development build

Early local builds used the temporary UUID:

```text
codex-local-status-bar@vdeng.local
```

`install.sh` automatically disables/removes that development UUID and installs the public UUID:

```text
codex-local-status-bar@vdeng-ai.github.io
```

The GSettings schema is unchanged, so existing position, font-size, and refresh-interval preferences are preserved.

## Uninstall

```bash
bash uninstall.sh
```

Or disable/remove the extension manually:

```bash
gnome-extensions disable codex-local-status-bar@vdeng-ai.github.io
rm -rf ~/.local/share/gnome-shell/extensions/codex-local-status-bar@vdeng-ai.github.io
```

Log out and back in afterward.

## Build

Build the GNOME extension ZIP:

```bash
bash pack.sh
```

The package is written to `dist/`.

## Development and testing

Parser, privacy, GNOME Shell I/O invariants, and the async reader fixture:

```bash
npm test
npm run check
npm run smoke:reader
```

Before installing UI changes into your real desktop, run the isolated nested-Shell smoke test:

```bash
npm run smoke:gnome
```

For the large-history regression, run `GNOME_SMOKE_LARGE_FIXTURE=1 npm run smoke:gnome`. It creates about 160 MB of transcripts and an obsolete response-log quota, then verifies that the panel renders the newer session percentages.

The smoke test uses a temporary extension directory and GSettings database, verifies the extension reaches `State: ACTIVE` and renders quota percentages, changes position/refresh/font settings live, and then shuts the nested Shell down.

The test suite also prevents runtime code from accidentally introducing:

- HTTP/HTTPS access
- `fetch()` / libsoup
- `auth.json` reads
- OAuth/access-token/refresh-token handling
- synchronous GNOME Shell file I/O such as `load_contents()` or `enumerate_children()`

## GNOME Extensions website

A submission to [extensions.gnome.org](https://extensions.gnome.org/) is planned. The project is being kept close to the GNOME Shell extension review guidelines: clean `enable()`/`disable()` lifecycle, async file I/O, native GSettings/preferences, no telemetry, and no bundled binaries.

Until the EGO package is approved, GitHub Releases are the canonical distribution channel.

## Project structure

```text
extension.js             GNOME top-bar indicator and settings bindings
prefs.js                 GNOME/Adwaita preferences window
icons/                   panel artwork
schemas/                 GSettings schema
lib/log-reader.js        read-only sqlite3 reader for persisted Codex response headers
lib/session-reader.js    async session JSONL fallback reader + mtime cache
lib/session-worker.js    child-process session reader and cache
lib/session-worker-reader.js Shell-side child lifecycle and quota-only messages
lib/usage-reader.js      merges/prioritizes local quota sources and pools
lib/rate-limits.js       pure quota/header/session parser
stylesheet.css           panel UI styles
test/                    parser, privacy, and async-I/O regression tests
smoke-test-gnome.sh      isolated nested-GNOME load test
install.sh               local source installer + legacy UUID migration
uninstall.sh             local uninstaller
pack.sh                  extension ZIP builder
SECURITY.md              runtime trust boundary and security invariants
```

## Security model

See [SECURITY.md](SECURITY.md) for the explicit runtime trust boundary.

The extension reads selected Codex response headers and session quota snapshots, plus the optional AGY quota file. The AGY exporter saves quota fields from the official CLI status line payload. Neither the extension nor the exporter contacts Google or OpenAI.

## Contributing

Bug reports, GNOME-version compatibility reports, and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Acknowledgements

The top-bar UX was inspired by [`ondrejbecva/codex-claude-status-bar`](https://github.com/ondrejbecva/codex-claude-status-bar). The original local-only architecture was inspired by [`Almighty-Shogun/codex-gnome-extension`](https://github.com/Almighty-Shogun/codex-gnome-extension).

The extension consumes quota metadata already available on the device.

## Disclaimer

This is an independent, unofficial project and is not affiliated with or endorsed by OpenAI or Google. OpenAI, ChatGPT, and Codex are trademarks of OpenAI; Google and Antigravity are trademarks of Google LLC.

The project uses its own original dual-arc quota logo as its project and GNOME top-bar identity. Official OpenAI and Antigravity icons are used solely inside the popup details menu to identify each corresponding local data source. Artwork and branding notes: [Project identity](docs/branding/README.md).

## License

[MIT](LICENSE)
