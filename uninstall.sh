#!/usr/bin/env bash
set -euo pipefail

TARGET_BASE="${AGY_PLUGINS_DIR:-$HOME/.gemini/config/plugins}"
DATA_BASE="${AGY_PLUGIN_DATA_DIR:-$HOME/.gemini/antigravity/plugin_data}"
PURGE=false

ALL_PLUGINS=(
  "context-monitor"
  "token-analytics"
  "session-time-machine"
  "agent-kanban"
  "change-radar"
  "skills-mcp-manager"
  "command-api-lab"
  "model-arena"
  "prompt-deck"
  "agent-pet"
  "notify-bridge"
)

SELECTED=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)
      SELECTED=("${ALL_PLUGINS[@]}")
      shift
      ;;
    --purge)
      PURGE=true
      shift
      ;;
    --dir)
      TARGET_BASE="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: ./uninstall.sh [--purge] [--all | plugin ...]"
      exit 0
      ;;
    *)
      SELECTED+=("$1")
      shift
      ;;
  esac
done

if [[ ${#SELECTED[@]} -eq 0 ]]; then
  SELECTED=("${ALL_PLUGINS[@]}")
fi

for plugin in "${SELECTED[@]}"; do
  DEST="$TARGET_BASE/$plugin"
  if [[ -d "$DEST" ]]; then
    echo "Removing $DEST"
    rm -rf "$DEST"
  else
    echo "Not installed: $plugin"
  fi
  if [[ "$PURGE" == "true" && -d "$DATA_BASE/$plugin" ]]; then
    echo "Purging plugin data: $DATA_BASE/$plugin"
    rm -rf "$DATA_BASE/$plugin"
  fi
done

echo "Uninstall complete."
