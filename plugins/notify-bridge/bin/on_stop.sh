#!/usr/bin/env bash
# Ultra-fast non-blocking Stop hook (<5ms):
# Captures stdin payload, spawns detached Node sender in background, and immediately returns {"decision":"allow"}.

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_DIR="${PLUGIN_DATA:-$HOME/.gemini/antigravity/plugin_data/notify-bridge}"

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for c in "$HOME/.local/bin/node" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
    [[ -x "$c" ]] && NODE_BIN="$c" && break
  done
fi

if [[ -n "$NODE_BIN" ]]; then
  PAYLOAD_FILE="$(mktemp "${TMPDIR:-/tmp}/nb-stop-XXXXXX.json")"
  cat > "$PAYLOAD_FILE" 2>/dev/null || true
  nohup "$NODE_BIN" "$PLUGIN_ROOT/src/hook-runner.mjs" "$DATA_DIR" "$PAYLOAD_FILE" </dev/null >/dev/null 2>&1 &
fi

printf '{"decision":"allow"}'
