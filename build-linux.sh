#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DIST="$ROOT/dist"
PKG_NAME="WeiboGreen-linux-portable"
STAGE="$DIST/$PKG_NAME"

rm -rf "$STAGE" "$DIST/$PKG_NAME.tar.gz"
mkdir -p "$STAGE"

for f in cli.js core.js archive.html weibogreen README.md 使用说明.md CLI.md LICENSE; do
  if [ -f "$ROOT/$f" ]; then
    cp "$ROOT/$f" "$STAGE/$f"
  fi
done
chmod +x "$STAGE/weibogreen" "$STAGE/cli.js" 2>/dev/null || true

tar -czf "$DIST/$PKG_NAME.tar.gz" -C "$DIST" "$PKG_NAME"
echo "Built: $DIST/$PKG_NAME.tar.gz"
