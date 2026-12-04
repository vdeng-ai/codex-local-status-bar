<img src="icons/logo.svg" width="64" height="64" alt="Codex Local Status Bar project logo">

# Codex Local Status Bar

See how much **OpenAI Codex quota** you have left in the **GNOME Shell top bar** on Linux. Track 5-hour and weekly limits from Codex CLI or Codex App, then click the indicator for reset times. You can also show Antigravity CLI quota.

**Lightweight local reads. Zero extra API requests. No access to login credentials.**

[Download latest release](https://github.com/vdeng-ai/codex-local-status-bar/releases/latest) · [Install](#installation) · [简体中文](README.zh-CN.md)

![GNOME top bar and quota popup showing sample Codex, GPT Reserve, and Antigravity Gemini quotas](docs/gnome-quota.png)

*Sample quota data.*

## Highlights

- **Separate quota pools.** See Codex, GPT Reserve, and optional Antigravity quota separately. Rotate them in one spot or show them side by side.
- **Reset times at a click.** The popup shows the remaining percentage, next reset, and age of each local snapshot.
- **Low-overhead refreshes.** A GJS worker parses new session entries incrementally, and refreshes reuse the existing GNOME panel and menu elements. Set a daily pause schedule or refresh on demand.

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

Download `codex-local-status-bar@vdeng-ai.github.io.shell-extension.zip` from the [latest release](https://github.com/vdeng-ai/codex-local-status-bar/releases/latest). If you are upgrading, disable the installed extension first with `gnome-extensions disable codex-local-status-bar@vdeng-ai.github.io`.

```bash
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

If the indicator helps you keep track of your quota, give the project a **Star** on GitHub.

## How local refresh works

The extension reads quota fields that Codex has already saved in its local response logs or session history. It uses `~/.codex` by default and respects `$CODEX_HOME`. The optional Antigravity exporter saves quota fields supplied by the CLI status line to a local cache.

```text
~/.codex/logs_*.sqlite ── read-only sqlite3 ──┐
                                             ├─ quota-pool parser ── GNOME top bar
~/.codex/sessions/**/*.jsonl ─ GJS child + append cache ┘
```

Each quota window uses the newest locally saved value. Codex App can show an updated value before it writes the corresponding snapshot to disk. Check the snapshot age in the popup. [Security and privacy model](SECURITY.md)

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

The exporter writes quota data to `${XDG_CACHE_HOME:-$HOME/.cache}/codex-local-status-bar/agy-quota.json`. The extension groups the 5-hour and weekly windows for each allowance into one pool, such as `AGY 3p` or `AGY Gemini`. Standalone buckets appear as separate pools.

Automatic reads are at least 15 minutes apart. Click **Refresh local data** to request a read on demand. After you close `agy`, the extension keeps the last snapshot and marks expired values as waiting for an update.

To disable capture, remove the exporter from `statusLine`. To hide the previous snapshot, delete the cache file and use **Refresh local data**.

## Interface

### Top bar

When a single pool is present:

```text
[icon] 5h 88% / 7d 83%
```

With multiple pools, the top bar rotates every 5 seconds by default and shows a page indicator (`1/2`, `2/2`). Rotation pauses while you hover over the indicator or open the popup.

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

- each quota pool with its Codex or Antigravity source icon
- remaining quota and reset time for each window
- the age of each snapshot and its local source
- **Refresh local data**
- **Settings…**

### Preferences

Settings are applied live:

- **Panel position:** Left / Right
- **Font size:** 12–32 px, adjusted with a numeric stepper
- **Rotate quota pools:** Enabled / Disabled (when disabled, shows all pools side by side separated by `|`)
- **Rotation interval:** 3 / 5 / 10 / 15 seconds (active when pool rotation is enabled)
- **Codex refresh interval:** 15 / 30 / 60 / 120 seconds
- **Pause automatic refresh** is enabled by default for both Codex and AGY from **22:00 to 08:30** local time. Each has its own switch and `From` / `Until` times in `HH:MM` format. Automatic refresh resumes at `Until`. Setting both times to the same value allows automatic refresh all day. **Refresh local data** works during either pause.

Default values are Right, 14 px, Rotate quota pools enabled, 5 seconds rotation interval, and 30 seconds refresh interval.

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
