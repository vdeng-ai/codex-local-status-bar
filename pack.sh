#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$ROOT/dist"
SCHEMA="$ROOT/schemas/org.gnome.shell.extensions.codex-local-status-bar.gschema.xml"
UUID="codex-local-status-bar@vdeng-ai.github.io"

for cmd in gnome-extensions glib-compile-schemas zip; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "$cmd not found" >&2; exit 1; }
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/schemas"
glib-compile-schemas --strict --targetdir="$TMP/schemas" "$ROOT/schemas"

mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR"/*.shell-extension.zip

gnome-extensions pack \
  --force \
  --out-dir="$OUT_DIR" \
  --schema="$SCHEMA" \
  --extra-source=lib \
  --extra-source=icons \
  --extra-source=prefs.js \
  --extra-source=stylesheet.css \
  "$ROOT"

# Match Release bundles: settings must also work after manual extraction.
(cd "$TMP" && zip -q "$OUT_DIR/$UUID.shell-extension.zip" schemas/gschemas.compiled)

echo "Bundle written to: $OUT_DIR"
