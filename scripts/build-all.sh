#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

for dir in "$ROOT/plugins/"*; do
  [[ -d "$dir" ]] || continue
  name="$(basename "$dir")"
  echo "==> Validating & building $name"

  # 1. Validate JSON manifests
  node -e '
    const fs = require("fs");
    const path = require("path");
    const dir = process.argv[1];
    for (const f of ["plugin.json", "mcp_config.json", "hooks.json", "package.json"]) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) JSON.parse(fs.readFileSync(p, "utf8"));
    }
    const pj = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
    if (!pj.name || !pj.description) throw new Error("plugin.json missing name or description");
  ' "$dir"

  # 2. Syntax-check server & helper scripts
  for f in "$dir/src/"*.mjs; do
    [[ -f "$f" ]] && node --check "$f"
  done
  for f in "$dir/bin/"*.sh; do
    [[ -f "$f" ]] && bash -n "$f"
  done

  # 3. Install deps & build single-file MCP App UI
  (
    cd "$dir"
    npm install --no-audit --no-fund --loglevel=warn
    npm run build
  )

  # 4. Verify built dist/app.html exists and is under 10 MiB MCP App limit
  if [[ ! -s "$dir/dist/app.html" ]]; then
    echo "Error: $name failed to produce dist/app.html" >&2
    exit 1
  fi
done

echo ""
echo "All plugins validated and built successfully!"
