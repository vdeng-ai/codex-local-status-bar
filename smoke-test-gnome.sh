#!/usr/bin/env bash
set -euo pipefail

UUID="codex-local-status-bar@vdeng-ai.github.io"
SCHEMA_ID="org.gnome.shell.extensions.codex-local-status-bar"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
DEST="$TMP/data/gnome-shell/extensions/$UUID"
LOG="$TMP/gnome-shell.log"
STATUS=1

cleanup() {
  if [[ $STATUS -eq 0 ]]; then
    fusermount3 -u "$TMP/runtime/gvfs" 2>/dev/null || fusermount -u "$TMP/runtime/gvfs" 2>/dev/null || true
    fusermount3 -u "$TMP/runtime/doc" 2>/dev/null || fusermount -u "$TMP/runtime/doc" 2>/dev/null || true
    rm -rf "$TMP" 2>/dev/null || true
  else
    echo "Retained smoke-test diagnostics: $TMP" >&2
  fi
}
trap cleanup EXIT

for cmd in gnome-shell gnome-extensions glib-compile-schemas timeout python3 gjs; do
  command -v "$cmd" >/dev/null 2>&1 || {
    echo "$cmd not found" >&2
    exit 1
  }
done

mkdir -p "$DEST/lib" "$DEST/icons" "$DEST/schemas" "$TMP/config/glib-2.0/settings"
cp "$ROOT/metadata.json" "$ROOT/extension.js" "$ROOT/prefs.js" "$ROOT/stylesheet.css" "$DEST/"
# Inspect the rendered panel in the isolated copy. ACTIVE alone does not prove
# that the first asynchronous quota refresh has completed.
python3 - "$DEST/extension.js" <<'PYCODE'
import pathlib
import sys
path = pathlib.Path(sys.argv[1])
source = path.read_text()
source = source.replace('    this._syncPanelLabels(panel, reserveCount);', """    this._syncPanelLabels(panel, reserveCount);
    const smokePanelText = this._usageBox.get_children()
      .filter(child => child.visible)
      .map(child => child.text)
      .join(' ');
    if (this._smokeLastPanel !== smokePanelText) {
      this._smokeLastPanel = smokePanelText;
      console.log(`Codex smoke panel: ${smokePanelText}`);
    }""")
source = source.replace('      this._renderPools(usage);', """      this._renderPools(usage);
      if (!this._smokeReuseChecked) {
        const panel = [...this._panelLabels];
        const rows = this._menuRows.map(entry => entry.row);
        for (let i = 0; i < 200; i++) {
          this._renderPools(usage);
          if (panel.length !== this._panelLabels.length ||
              rows.length !== this._menuRows.length ||
              !panel.every((actor, index) => actor === this._panelLabels[index]) ||
              !rows.every((row, index) => row === this._menuRows[index].row))
            throw new Error('Codex smoke actor reuse failed');
        }
        this._smokeReuseChecked = true;
        console.log('Codex smoke reuse: PASS (200 refreshes)');
      }""")
path.write_text(source)
PYCODE
cp "$ROOT/lib/"*.js "$DEST/lib/"
cp "$ROOT/icons/quota-mark.svg" "$ROOT/icons/codex.svg" "$ROOT/icons/agy.svg" "$DEST/icons/"
cp "$ROOT/schemas/org.gnome.shell.extensions.codex-local-status-bar.gschema.xml" "$DEST/schemas/"
glib-compile-schemas "$DEST/schemas"

# Preserve only the parent compositor socket for the optional nested backend.
export GNOME_SMOKE_PARENT_DISPLAY="${WAYLAND_DISPLAY:-}"
if [[ -n "$GNOME_SMOKE_PARENT_DISPLAY" && "$GNOME_SMOKE_PARENT_DISPLAY" != /* ]]; then
  export GNOME_SMOKE_PARENT_DISPLAY="${XDG_RUNTIME_DIR:-}/$GNOME_SMOKE_PARENT_DISPLAY"
fi
export XDG_DATA_HOME="$TMP/data"
export XDG_CONFIG_HOME="$TMP/config"
export XDG_CACHE_HOME="$TMP/cache"
export XDG_STATE_HOME="$TMP/state"
export XDG_RUNTIME_DIR="$TMP/runtime"
export GNOME_SHELL_SESSION_MODE=user
export GDK_BACKEND=wayland
export GIO_USE_VFS=local
mkdir -m 700 "$XDG_RUNTIME_DIR"
# A login shell would execute the users profile (possibly xhost or other
# desktop commands). Headless tests must also avoid the live display socket.
if [[ "${GNOME_SMOKE_HEADLESS:-0}" == 1 ]]; then
  unset DISPLAY
fi
export WAYLAND_DISPLAY=codex-smoke
export GSETTINGS_BACKEND=keyfile
export GSETTINGS_SCHEMA_DIR="$DEST/schemas"
export CODEX_HOME="$TMP/codex"
mkdir -p "$CODEX_HOME/sessions"
cat >"$CODEX_HOME/sessions/fixture.jsonl" <<'EOF'
{"timestamp":"2026-10-11T00:00:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","primary":{"used_percent":25,"window_minutes":300},"secondary":{"used_percent":40,"window_minutes":10080}}}}
EOF

if [[ "${GNOME_SMOKE_LARGE_FIXTURE:-0}" == 1 ]]; then
  # Reproduce histories that previously caused the Shell session reader to
  # time out and leave only an old 0%-remaining response-log snapshot visible.
  python3 - "$CODEX_HOME" <<'PY'
import pathlib
import sys
root = pathlib.Path(sys.argv[1])
quota = (root / 'sessions/fixture.jsonl').read_bytes()
line = b'{"type":"event_msg","payload":{"text":"' + b'x' * 960 + b'"}}\n'
for index in range(20):
    (root / f'sessions/large-{index}.jsonl').write_bytes(line * 8192 + quota)
PY
  sqlite3 "$CODEX_HOME/logs_2.sqlite" <<'SQL'
CREATE TABLE logs (id INTEGER PRIMARY KEY, ts INTEGER, ts_nanos INTEGER, feedback_log_body TEXT);
INSERT INTO logs VALUES (1, 1760000000, 0,
  'headers={"x-codex-primary-used-percent":"0","x-codex-primary-window-minutes":"300","x-codex-primary-reset-at":"1760000300","x-codex-secondary-used-percent":"100","x-codex-secondary-window-minutes":"10080"}');
SQL
fi

set +e
dbus-run-session bash -c '
  set -u
  UUID="codex-local-status-bar@vdeng-ai.github.io"
  SCHEMA_ID="org.gnome.shell.extensions.codex-local-status-bar"
  LOG="'"$LOG"'"

  gsettings set org.gnome.shell disable-user-extensions false
  gsettings set org.gnome.shell enabled-extensions "['\''$UUID'\'']"
  gsettings set org.gnome.desktop.screensaver lock-enabled false
  gsettings set org.gnome.desktop.session idle-delay 0
  gsettings set org.gnome.desktop.lockdown disable-lock-screen true
  gsettings set "$SCHEMA_ID" codex-pause-enabled false
  gsettings set "$SCHEMA_ID" agy-pause-enabled false

  if [[ "${GNOME_SMOKE_HEADLESS:-0}" == 1 ]]; then
    gnome-shell --headless --wayland --wayland-display=codex-smoke --no-x11 --virtual-monitor 1280x720 >"$LOG" 2>&1 &
  else
    WAYLAND_DISPLAY="$GNOME_SMOKE_PARENT_DISPLAY" gnome-shell --nested --wayland --wayland-display=codex-smoke >"$LOG" 2>&1 &
  fi
  SHELL_PID=$!
  trap '\''kill -TERM "$SHELL_PID" 2>/dev/null || true'\'' EXIT

  STATE=""
  INFO=""
  for _ in $(seq 1 15); do
    sleep 1
    INFO="$(timeout 3s gnome-extensions info "$UUID" 2>/dev/null || true)"
    if printf "%s\n" "$INFO" | grep -q "State: ACTIVE" &&
        grep -Fq "Codex smoke panel: 5h 75% / 7d 60%" "$LOG" &&
        grep -Fq "Codex smoke reuse: PASS" "$LOG"; then
      STATE="ACTIVE"
      break
    fi
    if ! kill -0 "$SHELL_PID" 2>/dev/null; then
      break
    fi
  done

  echo "--- EXTENSION INFO ---"
  printf "%s\n" "$INFO"

  if [ "$STATE" != "ACTIVE" ]; then
    echo "--- RELEVANT GNOME SHELL LOGS ---"
    grep -Ei -C 3 "codex-local|gtype|typeerror|referenceerror|extension.*error|js error" "$LOG" | tail -120 || true
    tail -80 "$LOG"
    kill -TERM "$SHELL_PID" 2>/dev/null || true
    wait "$SHELL_PID" 2>/dev/null || true
    exit 1
  fi

  echo "--- LIVE SETTINGS CHANGE ---"
  gsettings set "$SCHEMA_ID" panel-position "'\''left'\''"
  gsettings set "$SCHEMA_ID" refresh-interval "'\''fifteen-seconds'\''"
  gsettings set "$SCHEMA_ID" font-size "'\''twelve'\''"
  gsettings set "$SCHEMA_ID" rotate-pools false
  gsettings set "$SCHEMA_ID" rotation-interval "'\''three-seconds'\''"
  sleep 1
  gsettings set "$SCHEMA_ID" panel-position "'\''right'\''"
  gsettings set "$SCHEMA_ID" refresh-interval "'\''two-minutes'\''"
  gsettings set "$SCHEMA_ID" font-size "'\''thirty-two'\''"
  gsettings set "$SCHEMA_ID" rotate-pools true
  gsettings set "$SCHEMA_ID" rotation-interval "'\''fifteen-seconds'\''"
  sleep 1

  INFO_AFTER="$(timeout 3s gnome-extensions info "$UUID" 2>/dev/null || true)"
  printf "%s\n" "$INFO_AFTER"
  printf "panel-position=%s\n" "$(gsettings get "$SCHEMA_ID" panel-position)"
  printf "refresh-interval=%s\n" "$(gsettings get "$SCHEMA_ID" refresh-interval)"
  printf "font-size=%s\n" "$(gsettings get "$SCHEMA_ID" font-size)"
  printf "rotate-pools=%s\n" "$(gsettings get "$SCHEMA_ID" rotate-pools)"
  printf "rotation-interval=%s\n" "$(gsettings get "$SCHEMA_ID" rotation-interval)"

  if ! printf "%s\n" "$INFO_AFTER" | grep -q "State: ACTIVE"; then
    echo "Extension stopped being ACTIVE after live settings changes" >&2
    grep -Ei -C 3 "codex-local|gtype|typeerror|referenceerror|extension.*error|js error" "$LOG" | tail -120 || true
    kill -TERM "$SHELL_PID" 2>/dev/null || true
    wait "$SHELL_PID" 2>/dev/null || true
    exit 1
  fi

  echo "--- MULTI-POOL ROTATION ---"
  mkdir -p "$XDG_CACHE_HOME/codex-local-status-bar"
  cat >"$XDG_CACHE_HOME/codex-local-status-bar/agy-quota.json" <<'EOF'
{"observedAtMs":1760000000000,"buckets":[{"id":"3p-5h","remainingPercent":100,"resetsAtMs":null},{"id":"3p-weekly","remainingPercent":66.5,"resetsAtMs":null},{"id":"gemini-5h","remainingPercent":77.6,"resetsAtMs":null},{"id":"gemini-weekly","remainingPercent":40.6,"resetsAtMs":null}]}
EOF
  gsettings set "$SCHEMA_ID" rotate-pools true
  gsettings set "$SCHEMA_ID" rotation-interval "'\''three-seconds'\''"
  gnome-extensions disable "$UUID"
  sleep 1
  gnome-extensions enable "$UUID"

  ROTATION_PASS=0
  for _ in $(seq 1 12); do
    sleep 1
    if grep -Fq "Codex smoke panel: Codex 5h 75% / 7d 60% 1/3" "$LOG" &&
        grep -Fq "Codex smoke panel: AGY 3p 5h 100% / 7d 67% 2/3" "$LOG" &&
        grep -Fq "Codex smoke panel: AGY Gemini 5h 78% / 7d 41% 3/3" "$LOG"; then
      ROTATION_PASS=1
      break
    fi
  done
  if [ "$ROTATION_PASS" -ne 1 ]; then
    echo "Timed multi-pool rotation did not advance in GNOME Shell" >&2
    grep -F "Codex smoke panel:" "$LOG" || true
    tail -120 "$LOG"
    exit 1
  fi

  gsettings set "$SCHEMA_ID" rotate-pools false
  SIDE_BY_SIDE_PASS=0
  for _ in $(seq 1 5); do
    sleep 1
    if grep -Fq "Codex smoke panel: 5h 75% / 7d 60% | AGY 3p 5h 100% / 7d 67% | AGY Gemini 5h 78% / 7d 41%" "$LOG"; then
      SIDE_BY_SIDE_PASS=1
      break
    fi
  done
  if [ "$SIDE_BY_SIDE_PASS" -ne 1 ]; then
    echo "Toggling rotate-pools=false did not restore side-by-side rendering" >&2
    grep -F "Codex smoke panel:" "$LOG" || true
    tail -120 "$LOG"
    exit 1
  fi
  gsettings set "$SCHEMA_ID" rotate-pools true
  gsettings set "$SCHEMA_ID" rotation-interval "'\''five-seconds'\''"
  echo "Multi-pool rotation and side-by-side toggle: PASS"

  echo "--- DISABLE/ENABLE LIFECYCLE ---"
  for _ in $(seq 1 3); do
    gnome-extensions disable "$UUID"
    sleep 1
    gnome-extensions enable "$UUID"
    sleep 1
    INFO="$(timeout 3s gnome-extensions info "$UUID" 2>/dev/null || true)"
    if ! printf "%s\n" "$INFO" | grep -q "State: ACTIVE"; then
      echo "Extension failed to re-enable" >&2
      tail -120 "$LOG"
      exit 1
    fi
  done
  gnome-extensions disable "$UUID"
  sleep 1

  if grep -Ei "codex local status bar.*(failed|error)|extension codex-local-status-bar.*error|JS ERROR|sweeping|garbage collect|Theme parsing error.*(font-feature-settings|background-size|background-position)" "$LOG" >/dev/null 2>&1; then
    echo "Extension, GC, or stylesheet error found in isolated Shell log" >&2
    tail -120 "$LOG"
    exit 1
  fi

  kill -TERM "$SHELL_PID" 2>/dev/null || true
  wait "$SHELL_PID" 2>/dev/null || true

  echo "GNOME isolated smoke test: PASS (panel values, actor reuse, disable/enable, clean logs)"
'
STATUS=$?
set -e

if [[ $STATUS -ne 0 ]]; then
  echo "Smoke test failed. Full nested Shell log was: $LOG" >&2
  exit $STATUS
fi
