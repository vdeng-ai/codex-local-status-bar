# Security and Privacy Model

## Runtime trust boundary

`Codex Local Status Bar` is a local, read-only viewer for Codex and optional Antigravity quota snapshots.

Runtime code may read only:

- the extension's GNOME GSettings preferences;
- local Codex response-log databases:

  ```text
  ~/.codex/logs_*.sqlite
  ```

  or `$CODEX_HOME/logs_*.sqlite` when `CODEX_HOME` is explicitly set;
- the Codex session transcript tree as a fallback:

  ```text
  ~/.codex/sessions/**/*.jsonl
  ```

  or `$CODEX_HOME/sessions/**/*.jsonl`;
- `${XDG_CACHE_HOME:-$HOME/.cache}/codex-local-status-bar/agy-quota.json`, when present.

The response-log path is queried with the local `sqlite3` executable using `-readonly`. The extension does not open or modify the database itself and does not create a network request.

The optional AGY exporter runs when the official CLI invokes the configured status line command. It saves only quota bucket IDs, amounts or percentages, reset times, and a capture time. The extension and exporter neither launch `agy` nor send network requests.

## Response-log data minimization

A Codex HTTP log row may contain many unrelated response headers. The extension deliberately does **not** return the entire log row to GJS.

The fixed SQLite query locates complete JSON header objects and selects only recognized quota fields inside SQLite. Header order and unrelated delimiter headers are not required. Unrelated fields such as `set-cookie` remain inside SQLite and are never returned to the extension process. The query considers up to 64 recent quota-bearing rows so malformed or partial newer rows do not erase earlier valid windows or independent pools.

From that quota-only JSON object, the parser recognizes fields such as:

- `x-*-primary-used-percent` / `x-*-secondary-used-percent`;
- `x-*-primary-window-minutes` / `x-*-secondary-window-minutes`;
- reset timestamps / reset-after values;
- quota-pool names such as `gpt-reserve`;
- non-secret plan/active-limit labels used only for local presentation.

Independent prefixes are kept as independent quota pools. For example, the normal `x-codex-*` pool and `x-base-model-inference-*` / `gpt-reserve` pool are never merged into each other.

## Session fallback data minimization

For JSONL fallback, only `event_msg` records with `payload.type == "token_count"` and a non-null `payload.rate_limits` object are interpreted. Prompt text, model responses, tool calls, transcript file-path payloads, and account credentials are not surfaced by the UI.

The session parser extracts only quota percentages, window durations, reset metadata, pool identity, and timestamps required to select the newest snapshot.

## Explicit non-goals

Runtime code must not:

- read `auth.json` or another credential store;
- read browser cookies, browser Local Storage, or Electron credential/session stores;
- handle access tokens, refresh tokens, cookies, API keys, or OAuth state;
- open HTTP/HTTPS URLs;
- import or use libsoup;
- call `fetch()`;
- use `Gio.File.new_for_uri()`;
- launch Codex solely to force quota refreshes;
- invoke `codex app-server`, account APIs, or rate-limit RPCs;
- upload local data, telemetry, analytics, crash data, or identifiers.

The fact that a Codex response log was originally produced by the official Codex client does not authorize the extension to repeat that request. The extension only consumes the already-persisted local result.

## Polling behavior

The Codex refresh interval is user-selectable: 15, 30, 60, or 120 seconds (default: 30 seconds). AGY automatic reads are at least 15 minutes apart. Each provider has its own daily pause schedule, defaulting to 22:00–08:30 local time. Manual refresh can read either local source during a pause.

On each Codex refresh the extension:

1. asynchronously finds the newest local `logs_*.sqlite` database;
2. when `sqlite3` exists, executes one fixed read-only query through `Gio.Subprocess`;
3. requests quota metadata from an extension-owned GJS child that asynchronously scans session JSONL as a fallback/secondary source;
4. merges sources by timestamp while keeping quota pools independent.

Reads never overlap. Automatic ticks are skipped during a read; an explicit user refresh can queue one follow-up. Up to 20 recent JSONL candidates are compared by quota-event timestamp. Files are read asynchronously in 64 KiB chunks with main-loop yields; subsequent refreshes parse only appended bytes. Partial UTF-8 sequences and JSONL tails are retained until complete, while lines exceeding 1 MiB of buffered characters are skipped to keep memory bounded. Directory change notifications invalidate cached metadata; if watches are unavailable, enumeration falls back to polling. Watches and parser caches are released on disable.

Transcript parsing and its garbage collection run in the child process, which retains the index and append cache between refreshes. Only quota snapshots and scan diagnostics cross its stdout pipe; transcript content is never returned to Shell. The child is terminated on cancellation, read timeout, or extension disable and exits when its stdin closes. It is not an independently installed service. The Shell-side pipe reader caps each response at 16 KiB before JSON decoding and validates a fixed quota-summary schema, discarding unknown fields. The worker also has its own 30-second read deadline. Failing sources independently back off for 60, 120, 240, then 300 seconds; clearing caches does not bypass this cooldown. Cancellation during disable does not count as a source failure.

Panel/menu actors are reused on periodic refreshes, with text/style updates only when values change. Structural changes create or destroy only necessary actors. The visible UI is limited to eight pools, two windows per pool, and 64 characters per pool name. Unsupported Shell CSS properties are excluded.

If `sqlite3` is absent or the response-log query cannot produce quota data, session JSONL remains available automatically.

SQLite subprocess exit status is checked, queries time out after 15 seconds, and cancellation terminates the subprocess. Read errors are reported separately from empty data. A working alternate source remains usable; if no source can provide data after a failure, the UI retains its previous snapshot and labels it as a failed refresh.

## Freshness limitation

The Codex desktop UI may temporarily show a value newer than any locally persisted quota snapshot. For example, the app can hold an updated quota response in process memory before a matching response-header record is written to `logs_*.sqlite`.

The extension does not cross its security boundary to eliminate this lag. It will not inspect browser credential stores, scrape Electron process memory, invoke app-server, or issue its own account request. The popup exposes update age so this local-persistence lag remains visible.

## Regression protection

`test/no-network.test.js` scans the Shell runtime, preferences runtime, and readers/parsers and fails if common network or credential-handling primitives are introduced.

`test/no-sync-shell-io.test.js` rejects synchronous Gio file calls in the GNOME Shell runtime.

`smoke-test-reader.sh` creates an isolated local SQLite response-log fixture plus session fallback and verifies that independent Codex and GPT Reserve pools are parsed correctly.

`smoke-test-gnome.sh` loads the extension in an isolated nested/headless GNOME Shell, verifies actor reuse and repeated disable/enable, and rejects relevant JS/GC/CSS errors. It uses temporary configuration, cache, state, runtime and display paths with a private D-Bus session, avoids login profiles, and selects the generic user session mode.

`test/panel-lifecycle.test.js` verifies actor reuse, bounded UI size, refresh de-duplication and stale asynchronous callbacks. Reader integration tests inject stalled, malformed and oversized workers and verify cleanup, retry and source backoff. `test/install.test.js` uses mocked desktop commands to verify install preparation, safe disabling and rollback without changing the real desktop.

Source installs stage and schema-check files before disabling the installed extension; failed replacement restores the old directory. Installation never hot-enables the extension. Save work and log out/in before enabling it so cached Shell modules are replaced.

These automated checks are conservative guardrails rather than a formal security proof. Code review remains required for changes to `extension.js`, `prefs.js`, and `lib/`.
