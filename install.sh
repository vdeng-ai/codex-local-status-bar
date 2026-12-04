#!/usr/bin/env bash
set -euo pipefail

UUID="codex-local-status-bar@vdeng-ai.github.io"
LEGACY_UUID="codex-local-status-bar@vdeng.local"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXTENSIONS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
DEST="$EXTENSIONS_DIR/$UUID"
LEGACY_DEST="$EXTENSIONS_DIR/$LEGACY_UUID"

for cmd in gnome-extensions glib-compile-schemas gjs; do
  command -v "$cmd" >/dev/null 2>&1 || {
    echo "$cmd not found" >&2
    exit 1
  }
done

# Prepare a complete package before touching the installed extension. A failed
# copy/schema compilation must leave the old files and running extension alone.
mkdir -p "$EXTENSIONS_DIR"
STAGE="$(mktemp -d "$EXTENSIONS_DIR/.codex-local-status-bar.XXXXXX")"
BACKUP=""
cleanup() {
  rm -rf "$STAGE"
  if [[ -n "$BACKUP" && ! -e "$DEST" ]]; then
    mv "$BACKUP/previous" "$DEST"
  fi
  if [[ -n "$BACKUP" ]]; then
    rm -rf "$BACKUP"
  fi
}
trap cleanup EXIT
mkdir -p "$STAGE/lib" "$STAGE/icons" "$STAGE/schemas"
cp "$ROOT/metadata.json" "$ROOT/extension.js" "$ROOT/prefs.js" "$ROOT/stylesheet.css" "$STAGE/"
cp "$ROOT/lib/"*.js "$STAGE/lib/"
cp "$ROOT/icons/quota-mark.svg" "$ROOT/icons/codex.svg" "$ROOT/icons/agy.svg" "$STAGE/icons/"
cp "$ROOT/schemas/org.gnome.shell.extensions.codex-local-status-bar.gschema.xml" "$STAGE/schemas/"
glib-compile-schemas --strict "$STAGE/schemas"

# Stop the old worker before replacing its on-disk modules. Never hot-enable
# after copying: GNOME Shell may still have the old ES modules cached.
if gnome-extensions info "$UUID" >/dev/null 2>&1; then
  gnome-extensions disable "$UUID" || {
    echo "Could not disable the installed extension; installation aborted." >&2
    exit 1
  }
elif [[ -e "$DEST" ]]; then
  echo "Cannot contact the installed extension. Run the update from your GNOME session." >&2
  exit 1
fi

# The schema ID/path are unchanged, preserving position/font/refresh settings.
if gnome-extensions info "$LEGACY_UUID" >/dev/null 2>&1; then
  gnome-extensions disable "$LEGACY_UUID"
elif [[ -d "$LEGACY_DEST" ]]; then
  echo "Cannot contact the legacy extension; migration aborted without removing its files." >&2
  exit 1
fi
if [[ -d "$LEGACY_DEST" ]]; then
  rm -rf "$LEGACY_DEST"
  echo "Migrated legacy extension UUID: $LEGACY_UUID"
fi

if [[ -e "$DEST" ]]; then
  BACKUP="$(mktemp -d "$EXTENSIONS_DIR/.codex-local-status-bar-backup.XXXXXX")"
  mv "$DEST" "$BACKUP/previous"
fi
mv "$STAGE" "$DEST"

cat <<EOF
Installed: $DEST
The extension is left disabled for a safe update.

To load this version on GNOME 46+:
  1. Save your work, then log out and back in.
  2. Enable the extension:
     gnome-extensions enable "$UUID"

Disable/enable alone does not reload cached JavaScript modules.
Do not use Alt+F2 -> r for this extension update. An in-place GNOME Shell
restart can hang when several third-party extensions are loaded.

Verify:
  gnome-extensions info "$UUID"

Open settings:
  gnome-extensions prefs "$UUID"
EOF
