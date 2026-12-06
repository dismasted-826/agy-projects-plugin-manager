#!/usr/bin/env sh
set -eu

REPO="${AGY_PM_REPO:-dismasted-826/agy-projects-plugin-manager}"
BRANCH="${AGY_PM_BRANCH:-main}"
GEMINI_DIR="${AGY_GEMINI_DIR:-$HOME/.gemini}"
PLUGINS_DIR="${AGY_PLUGINS_DIR:-$GEMINI_DIR/config/plugins}"
LOCAL_RUNNER="$PLUGINS_DIR/agy-projects-plugin-manager/dist/uninstall.mjs"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 20 is required." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agy-pm-uninstall.XXXXXX")"
TMP_SCRIPT="$TMP_DIR/uninstall.mjs"
trap 'rm -rf "$TMP_DIR"' EXIT

if [ -f "$LOCAL_RUNNER" ]; then
  cp "$LOCAL_RUNNER" "$TMP_SCRIPT"
else
  URL="https://raw.githubusercontent.com/$REPO/$BRANCH/dist/uninstall.mjs"
  echo "Fetching uninstaller from $URL ..."
  curl -fsSL "$URL" -o "$TMP_SCRIPT"
fi

node "$TMP_SCRIPT" "$@"
