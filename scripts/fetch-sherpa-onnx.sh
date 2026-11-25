#!/usr/bin/env bash
set -euo pipefail

# 下载官方 sherpa-onnx Android AAR 到 app/android/app/libs/，供 OfflineAsrEngine 本地 SenseVoice 推理使用。
VERSION="${SHERPA_ONNX_VERSION:-2.0.3}"
AAR_NAME="sherpa-onnx-${VERSION}.aar"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LIBS_DIR="${ROOT_DIR}/app/android/app/libs"
OUT_PATH="${LIBS_DIR}/${AAR_NAME}"

PRIMARY_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/v${VERSION}/${AAR_NAME}"
MIRROR_URL="https://ghfast.top/${PRIMARY_URL}"

mkdir -p "${LIBS_DIR}"
rm -f "${LIBS_DIR}"/sherpa-onnx-*.aar.tmp

if [ -s "${OUT_PATH}" ]; then
  echo "已存在 ${OUT_PATH} ($(wc -c < "${OUT_PATH}") bytes)"
  exit 0
fi

echo "下载官方 sherpa-onnx Android AAR (${VERSION})..."
if ! curl -fL --retry 3 --connect-timeout 20 -o "${OUT_PATH}.tmp" "${PRIMARY_URL}"; then
  echo "GitHub 直连失败，尝试镜像: ${MIRROR_URL}"
  curl -fL --retry 3 --connect-timeout 20 -o "${OUT_PATH}.tmp" "${MIRROR_URL}"
fi

mv "${OUT_PATH}.tmp" "${OUT_PATH}"
echo "已就绪: ${OUT_PATH} ($(wc -c < "${OUT_PATH}") bytes)"
