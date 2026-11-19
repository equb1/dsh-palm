#!/usr/bin/env bash
set -euo pipefail

VERSION_NAME="${1:-0.2.8}"
VERSION_CODE="${2:-28}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# 清理旧的 Metro 缓存与生成资产
rm -rf "$ROOT/app/android/app/build/generated/assets/react/release" 2>/dev/null || true
rm -rf "$ROOT/app/android/app/build/intermediates/assets/release/mergeReleaseAssets" 2>/dev/null || true

# 定位 JDK 17+
if [ -z "${JAVA_HOME:-}" ]; then
  for cand in "/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
              "/Applications/Android Studio Preview.app/Contents/jbr/Contents/Home" \
              "$HOME/Library/Java/JavaVirtualMachines"/*/Contents/Home \
              /Library/Java/JavaVirtualMachines/*/Contents/Home; do
    if [ -x "$cand/bin/java" ]; then
      export JAVA_HOME="$cand"
      break
    fi
  done
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$PATH"
export DSH_PALM_VERSION_NAME="$VERSION_NAME"
export DSH_PALM_VERSION_CODE="$VERSION_CODE"

echo "=== 开始构建 dsh-palm Android Release APK ==="
echo "Version: $VERSION_NAME ($VERSION_CODE)"
echo "JAVA_HOME: ${JAVA_HOME:-none}"
echo "ANDROID_HOME: $ANDROID_HOME"

# 1. 确保最新 bridge 已经打好
node "$ROOT/scripts/build-bridge.mjs"

# 1.5 运行时资产自检：payload 裁剪误删过 yaml/dist/doc，完整模式会直接起不来
if [ -f "$ROOT/app/android/app/src/main/assets/payload.bin" ]; then
  node "$ROOT/scripts/verify-runtime.mjs"
else
  echo "提示：没有 payload.bin，按 Lite 构建处理（完整引擎不可用）"
fi
if [ -d "$ROOT/runtime/build/stage" ]; then
  node "$ROOT/scripts/prune-payload.mjs" --check
fi

# 2. 执行 Gradle 构建
cd "$ROOT/app/android"
sh gradlew :app:assembleRelease --no-daemon

# 3. 产物归档
APK="$ROOT/app/android/app/build/outputs/apk/release/app-release.apk"
if [ ! -f "$APK" ]; then
  echo "错误：未找到生成的 APK：$APK"
  exit 1
fi

mkdir -p "$ROOT/dist"
TARGET="$ROOT/dist/dsh-palm-${VERSION_NAME}-arm64.apk"
cp -f "$APK" "$TARGET"

echo "=== APK 构建成功！==="
echo "路径: $TARGET"
ls -lh "$TARGET"

# 4. 更新发布元数据（如果目录存在）
if [ -d "$ROOT/site/assets" ]; then
  node "$ROOT/scripts/write-release-meta.mjs" "$VERSION_NAME" "$TARGET" || true
fi
