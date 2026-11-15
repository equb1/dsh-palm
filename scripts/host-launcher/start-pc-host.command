#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-8787}"
NO_PAIR="${DSH_PALM_NO_PAIR:-0}"
INSTALL_STARTUP=0
UNINSTALL_STARTUP=0
BRIDGE_URL="${DSH_PALM_BRIDGE_URL:-https://github.com/equb1/dsh-palm/releases/latest/download/dsh-palm-bridge.cjs}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port|-p)
      PORT="$2"
      shift 2
      ;;
    --no-pair)
      NO_PAIR=1
      shift
      ;;
    --install-startup)
      INSTALL_STARTUP=1
      shift
      ;;
    --uninstall-startup)
      UNINSTALL_STARTUP=1
      shift
      ;;
    *)
      shift
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="$HOME/.dsh-palm"
CACHED_BRIDGE="$DATA_DIR/dsh-palm-bridge.cjs"
PLIST_PATH="$HOME/Library/LaunchAgents/cool.cnb.dshpalm.host.plist"

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$candidate" ]]; then
      echo "$candidate"
      return 0
    fi
  done
  if [[ -d "$HOME/.dsh/dsh-runtimes" ]]; then
    local dsh_node
    dsh_node="$(find "$HOME/.dsh/dsh-runtimes" -type f -name node -path '*/dependencies/node/*' 2>/dev/null | head -n 1 || true)"
    if [[ -n "$dsh_node" && -x "$dsh_node" ]]; then
      echo "$dsh_node"
      return 0
    fi
  fi
  return 1
}

resolve_bridge() {
  local repo_candidate="$SCRIPT_DIR/../../dist/dsh-palm-bridge.cjs"
  for candidate in "$SCRIPT_DIR/dsh-palm-bridge.cjs" "$repo_candidate" "$CACHED_BRIDGE"; do
    if [[ -f "$candidate" ]]; then
      echo "$candidate"
      return 0
    fi
  done
  echo "未找到本地 dsh-palm-bridge.cjs，正在下载到 $CACHED_BRIDGE ..." >&2
  mkdir -p "$DATA_DIR"
  if curl -fsSL "$BRIDGE_URL" -o "$CACHED_BRIDGE"; then
    echo "$CACHED_BRIDGE"
    return 0
  fi
  echo "❌ 自动下载 dsh-palm-bridge.cjs 失败，请手动放入 $CACHED_BRIDGE 或脚本同目录。" >&2
  return 1
}

if [[ "$UNINSTALL_STARTUP" == "1" ]]; then
  if [[ -f "$PLIST_PATH" ]]; then
    launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
    rm -f "$PLIST_PATH"
    echo "✅ 已卸载 macOS 开机自启：$PLIST_PATH"
  else
    echo "ℹ️ 当前未设置开机自启。"
  fi
  exit 0
fi

if [[ "$INSTALL_STARTUP" == "1" ]]; then
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "❌ --install-startup 仅支持 macOS LaunchAgent。"
    exit 1
  fi
  NODE_BIN="$(find_node)" || { echo "❌ 未找到 Node 运行时，请先启动一次 DeepSeek 桌面版。"; exit 1; }
  BRIDGE_FILE="$(resolve_bridge)" || exit 1
  mkdir -p "$HOME/Library/LaunchAgents" "$DATA_DIR"
  EXTRA_ARG=""
  if [[ "$NO_PAIR" == "1" ]]; then
    EXTRA_ARG="      <string>--no-pair</string>"
  fi
  cat >"$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>cool.cnb.dshpalm.host</string>
    <key>ProgramArguments</key>
    <array>
      <string>$NODE_BIN</string>
      <string>$BRIDGE_FILE</string>
      <string>--port</string>
      <string>$PORT</string>
$EXTRA_ARG
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$DATA_DIR/host.log</string>
    <key>StandardErrorPath</key>
    <string>$DATA_DIR/host.log</string>
  </dict>
</plist>
EOF
  launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
  launchctl load "$PLIST_PATH"
  echo "✅ 已配置 macOS 开机自启（日志见 $DATA_DIR/host.log）：$PLIST_PATH"
  exit 0
fi

echo ""
echo "=================================================="
echo "  dsh-palm 电脑宿主一键启动器 (macOS / Linux)"
echo "=================================================="

NODE_BIN="$(find_node)" || {
  echo "❌ 未找到 Node.js，且未检测到 DeepSeek 客户端内置运行环境 (~/.dsh/dsh-runtimes)。"
  echo "👉 请先安装并打开一次电脑版 DeepSeek，或安装 Node.js 20+ 后重试。"
  exit 1
}
echo "使用运行时: $NODE_BIN"

BRIDGE_FILE="$(resolve_bridge)" || exit 1

ARGS=("$BRIDGE_FILE" "--port" "$PORT")
if [[ "$NO_PAIR" == "1" ]]; then
  ARGS+=("--no-pair")
fi

exec "$NODE_BIN" "${ARGS[@]}"
