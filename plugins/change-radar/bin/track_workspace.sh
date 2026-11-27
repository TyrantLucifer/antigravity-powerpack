#!/usr/bin/env bash
# Records active workspacePaths, cwd, conversationId, and transcriptPath for Change Radar.
# Always outputs "{}" and exits 0.

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
DATA_DIR="${PLUGIN_DATA:-$HOME/.gemini/config/plugins/change-radar/.data}"

node -e '
const fs = require("fs");
const path = require("path");
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  try {
    const payload = JSON.parse(raw || "{}");
    const dataDir = process.argv[1];
    if (dataDir && (payload.conversationId || payload.cwd || (payload.workspacePaths && payload.workspacePaths.length))) {
      fs.mkdirSync(dataDir, { recursive: true });
      const rec = {
        conversationId: payload.conversationId || "",
        workspacePaths: Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [],
        cwd: payload.cwd || "",
        transcriptPath: payload.transcriptPath || "",
        updatedAt: new Date().toISOString()
      };
      const file = path.join(dataDir, "active_context.json");
      const tmp = file + ".tmp." + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(rec, null, 2));
      fs.renameSync(tmp, file);
    }
  } catch (_) {}
  process.stdout.write("{}");
});
' "$DATA_DIR" 2>/dev/null || printf '{}'
