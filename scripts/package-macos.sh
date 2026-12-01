#!/usr/bin/env bash
# 使用 Tauri 统一打包，确保 Web 资源、窗口配置和图标进入应用包。
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo '此脚本仅支持 macOS' >&2
  exit 1
fi
pnpm build --bundles app,dmg
