#!/usr/bin/env bash
# Start CoWork-OS in dev mode: Node 24 via nvm, Zscaler CA, Electron binary fallback.
set -euo pipefail
cd "$(dirname "$0")"

NODE_VERSION="${NODE_VERSION:-24.22.2}"
export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-$HOME/comProjects/ZscalerCA.pem}"

# shellcheck disable=SC1091
source "$HOME/.nvm/nvm.sh"
nvm use "$NODE_VERSION" >/dev/null
echo "Node $(node -v)"

if [ ! -d node_modules ]; then
  echo "Installing dependencies..."
  npm install
fi

# Electron's own downloader fails behind Zscaler; fall back to curl.
if [ ! -f node_modules/electron/path.txt ]; then
  ver=$(node -p "require('./node_modules/electron/package.json').version")
  arch=$(uname -m | sed 's/x86_64/x64/')
  zip="$(mktemp -d)/electron.zip"
  echo "Downloading Electron v$ver ($arch) via curl..."
  curl -fSL --cacert "$NODE_EXTRA_CA_CERTS" -o "$zip" \
    "https://github.com/electron/electron/releases/download/v$ver/electron-v$ver-darwin-$arch.zip"
  mkdir -p node_modules/electron/dist
  unzip -q -o "$zip" -d node_modules/electron/dist
  printf 'Electron.app/Contents/MacOS/Electron' > node_modules/electron/path.txt
fi

# Kill any running dev instance first (the dev launcher refuses to start otherwise).
if pkill -f "$PWD/node_modules/electron/dist" 2>/dev/null; then
  echo "Stopped running CoWork-OS instance"
  for _ in $(seq 1 20); do
    pgrep -f "$PWD/node_modules/electron/dist" >/dev/null || break
    sleep 0.5
  done
  pkill -9 -f "$PWD/node_modules/electron/dist" 2>/dev/null || true
fi

exec npm run dev
