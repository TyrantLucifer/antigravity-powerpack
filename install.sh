#!/usr/bin/env bash
set -euo pipefail

# Antigravity Powerpack Installer
# Works both locally (`./install.sh [plugins...]`) and remotely via curl:
#   curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash -s -- context-monitor token-analytics

REPO_SLUG="${AGY_POWERPACK_REPO:-TyrantLucifer/antigravity-powerpack}"
BRANCH="${AGY_POWERPACK_REF:-main}"
TARGET_BASE="${AGY_PLUGINS_DIR:-$HOME/.gemini/config/plugins}"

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

usage() {
  cat <<'EOF'
Antigravity Powerpack Installer

Usage:
  ./install.sh [options] [plugin ...]

Options:
  --all              Install/update all 11 plugins (default when no plugin names given)
  --list             List available plugins
  --dir <path>       Target plugins directory (default: ~/.gemini/config/plugins)
  --ref <branch|tag> Git branch or tag when installing remotely (default: main)
  -h, --help         Show this help message

Available plugins:
  context-monitor       Session context window & per-part token breakdown
  token-analytics       Day/week/month/year token stats, heatmap, speed & cost
  session-time-machine  Cross-session full-text search & memory attachment
  agent-kanban          Visual Kanban board with background agent dispatch
  change-radar          Git diff heatmap, module impact graph & review panel
  skills-mcp-manager    Visual Skills, MCP, Plugins & Rules manager + importer
  command-api-lab       HTTP API & CLI workbench with history harvester & diff
  model-arena           Concurrent multi-model PK arena with blind voting
  prompt-deck           Stream-Deck parameterized prompt launcher & miner
  agent-pet             Pixel-art cyber coding companion & Pomodoro timer
  notify-bridge         Feishu/Lark Bot, Bark & Webhook mobile push on task completion

Examples:
  ./install.sh
  ./install.sh context-monitor token-analytics
  curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash
EOF
}

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

SELECTED=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)
      SELECTED=("${ALL_PLUGINS[@]}")
      shift
      ;;
    --list)
      printf '%s\n' "${ALL_PLUGINS[@]}"
      exit 0
      ;;
    --dir)
      TARGET_BASE="$2"
      shift 2
      ;;
    --ref)
      BRANCH="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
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

# Verify prerequisites
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) and npm are required." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$NODE_MAJOR" -lt 18 ]]; then
  echo "Error: Node.js >= 18 is required (found v$(node -v))." >&2
  exit 1
fi

# Determine source directory (local checkout vs remote tarball)
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

TMP_DIR=""
cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

if [[ -n "$SCRIPT_DIR" && -d "$SCRIPT_DIR/plugins" ]]; then
  SRC_ROOT="$SCRIPT_DIR"
  echo "==> Installing from local repository: $SRC_ROOT"
else
  TMP_DIR="$(mktemp -d)"
  TAR_URL="https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz"
  if [[ "$BRANCH" == v* ]]; then
    TAR_URL="https://github.com/${REPO_SLUG}/archive/refs/tags/${BRANCH}.tar.gz"
  fi
  echo "==> Downloading ${REPO_SLUG} (${BRANCH})..."
  curl -fsSL "$TAR_URL" | tar -xz -C "$TMP_DIR"
  SRC_ROOT="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [[ -z "$SRC_ROOT" || ! -d "$SRC_ROOT/plugins" ]]; then
    echo "Error: Failed to locate plugins directory in downloaded archive." >&2
    exit 1
  fi
fi

mkdir -p "$TARGET_BASE"

INSTALLED=()
for plugin in "${SELECTED[@]}"; do
  SRC_PLUGIN="$SRC_ROOT/plugins/$plugin"
  if [[ ! -d "$SRC_PLUGIN" ]]; then
    echo "Error: Unknown plugin '$plugin'. Use --list to see available plugins." >&2
    exit 1
  fi

  DEST_PLUGIN="$TARGET_BASE/$plugin"
  echo ""
  echo "==> Installing plugin: $plugin -> $DEST_PLUGIN"
  mkdir -p "$DEST_PLUGIN"

  # Copy plugin sources while preserving any local .data directory
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete \
      --exclude='node_modules' \
      --exclude='dist' \
      --exclude='.data' \
      --exclude='.DS_Store' \
      "$SRC_PLUGIN/" "$DEST_PLUGIN/"
  else
    find "$DEST_PLUGIN" -mindepth 1 -maxdepth 1 ! -name '.data' ! -name 'node_modules' -exec rm -rf {} +
    cp -R "$SRC_PLUGIN/." "$DEST_PLUGIN/"
  fi

  if [[ -d "$DEST_PLUGIN/bin" ]]; then
    chmod +x "$DEST_PLUGIN/bin/"*.sh 2>/dev/null || true
  fi

  echo "    Installing npm dependencies & building UI bundle..."
  (
    cd "$DEST_PLUGIN"
    npm install --prefer-offline --no-audit --no-fund --silent
    npm run build --silent
  )
  INSTALLED+=("$plugin")
done

# If running inside an Antigravity terminal, gently refresh each plugin's MCP server
if [[ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
  LS_ADDR="${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}"
  echo ""
  echo "==> Refreshing running Antigravity MCP servers..."
  for plugin in "${INSTALLED[@]}"; do
    MCP_CFG="$TARGET_BASE/$plugin/mcp_config.json"
    if [[ -f "$MCP_CFG" ]]; then
      SERVERS="$(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(Object.keys(c.mcpServers||{}).join("\n"));' "$MCP_CFG" 2>/dev/null || true)"
      while IFS= read -r srv; do
        [[ -z "$srv" ]] && continue
        curl -sf -X POST \
          -H "Content-Type: application/json" \
          -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
          -d "{\"serverName\": \"${plugin}_${srv}\"}" \
          "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" >/dev/null 2>&1 || true
      done <<< "$SERVERS"
    fi
  done
fi

echo ""
echo "Done! Installed ${#INSTALLED[@]} plugin(s): ${INSTALLED[*]}"
echo "Open Antigravity -> Side Pane (+) menu or Left Sidebar to launch your plugins."
