#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for c in "$HOME/.local/bin/node" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
    [[ -x "$c" ]] && NODE_BIN="$c" && break
  done
fi
exec "$NODE_BIN" "$PLUGIN_ROOT/src/server.mjs" "$@"
