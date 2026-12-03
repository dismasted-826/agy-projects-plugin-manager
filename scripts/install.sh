#!/usr/bin/env sh
set -eu

REPO="${AGY_PM_REPO:-dismasted-826/agy-projects-plugin-manager}"
BRANCH="${AGY_PM_BRANCH:-main}"
GEMINI_DIR="${AGY_GEMINI_DIR:-$HOME/.gemini}"
PLUGINS_DIR="${AGY_PLUGINS_DIR:-$GEMINI_DIR/config/plugins}"
DEST="$PLUGINS_DIR/agy-projects-plugin-manager"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 20 is required." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TAR_URL="https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz"
echo "Downloading $TAR_URL ..."
curl -fsSL "$TAR_URL" | tar -xz -C "$TMP_DIR"

EXTRACTED="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [ ! -f "$EXTRACTED/dist/server.mjs" ]; then
  echo "Building plugin bundle..."
  (cd "$EXTRACTED" && npm install && npm run build)
fi

mkdir -p "$DEST"
for item in plugin.json mcp_config.json README.md LICENSE assets dist; do
  if [ -e "$EXTRACTED/$item" ]; then
    rm -rf "$DEST/$item"
    cp -R "$EXTRACTED/$item" "$DEST/$item"
  fi
done

echo "Installed AGY Projects Plugin Manager to: $DEST"
echo "Open the side pane '+' menu or left sidebar in Antigravity to launch 'Plugin Manager'."
