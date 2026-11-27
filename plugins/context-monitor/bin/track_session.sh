#!/usr/bin/env bash
# Lightweight hook to record the currently active conversationId and transcriptPath.
# Must always exit 0 and print "{}" so it never blocks the agent loop.

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
DATA_DIR="${PLUGIN_DATA:-$HOME/.gemini/config/plugins/context-monitor/.data}"

node -e '
const fs = require("fs");
const path = require("path");
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const payload = JSON.parse(raw || "{}");
    const dataDir = process.argv[1];
    if (payload.conversationId && dataDir) {
      fs.mkdirSync(dataDir, { recursive: true });
      const record = {
        conversationId: payload.conversationId,
        transcriptPath: payload.transcriptPath || "",
        artifactDirectoryPath: payload.artifactDirectoryPath || "",
        modelName: payload.modelName || "",
        hookEventName: payload.hookEventName || "",
        updatedAt: new Date().toISOString()
      };
      const target = path.join(dataDir, "active_session.json");
      const tmp = target + ".tmp." + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
      fs.renameSync(tmp, target);
    }
  } catch (_) {}
  process.stdout.write("{}");
});
' "$DATA_DIR" 2>/dev/null || printf '{}'
