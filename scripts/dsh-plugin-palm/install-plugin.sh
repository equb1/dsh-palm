#!/usr/bin/env bash
set -euo pipefail

DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PORT="${1:-8787}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_DEST="$DSH_HOME/plugins/dsh-plugin-palm"
PROFILE_DIR="$DSH_HOME/profiles/web"
PATCH_FILE="$PROFILE_DIR/cordis.patch.yml"

mkdir -p "$PLUGIN_DEST" "$PROFILE_DIR"
cp "$SCRIPT_DIR/package.json" "$PLUGIN_DEST/package.json"
cp "$SCRIPT_DIR/index.cjs" "$PLUGIN_DEST/index.cjs"

if [ -f "$SCRIPT_DIR/dsh-palm-bridge.cjs" ]; then
  cp "$SCRIPT_DIR/dsh-palm-bridge.cjs" "$PLUGIN_DEST/dsh-palm-bridge.cjs"
elif [ -f "$SCRIPT_DIR/../../dist/dsh-palm-bridge.cjs" ]; then
  cp "$SCRIPT_DIR/../../dist/dsh-palm-bridge.cjs" "$PLUGIN_DEST/dsh-palm-bridge.cjs"
fi

if [ -f "$PATCH_FILE" ]; then
  if ! grep -q "dsh-plugin-palm" "$PATCH_FILE"; then
    printf '\n- %s:\n    port: %s\n' "$PLUGIN_DEST" "$PORT" >> "$PATCH_FILE"
  fi
else
  printf -- '- %s:\n    port: %s\n' "$PLUGIN_DEST" "$PORT" > "$PATCH_FILE"
fi

echo "✅ 已安装 dsh-plugin-palm 到: $PLUGIN_DEST"
echo "   下次启动桌面版 DeepSeek 即可在手机 App 中自动发现或扫码直连。"
