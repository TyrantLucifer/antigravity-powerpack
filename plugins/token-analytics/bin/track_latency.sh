#!/usr/bin/env bash
# Records millisecond-precision model invocation timing (PreInvocation -> PostInvocation).
# Never modifies tool permissions and always exits 0 with "{}".

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
DATA_DIR="${PLUGIN_DATA:-$HOME/.gemini/config/plugins/token-analytics/.data}"

node -e '
const fs = require("fs");
const path = require("path");
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  try {
    const payload = JSON.parse(raw || "{}");
    const event = payload.hookEventName || "";
    const convId = payload.conversationId;
    const dataDir = process.argv[1];
    if (convId && dataDir) {
      fs.mkdirSync(dataDir, { recursive: true });
      const inflightFile = path.join(dataDir, "inflight.json");
      const logFile = path.join(dataDir, "latency_log.jsonl");
      const now = Date.now();

      let inflight = {};
      try { inflight = JSON.parse(fs.readFileSync(inflightFile, "utf8")); } catch {}

      if (event === "PreInvocation") {
        inflight[convId] = {
          startMs: now,
          invocationNum: payload.invocationNum ?? null,
          initialNumSteps: payload.initialNumSteps ?? null,
          modelName: payload.modelName || ""
        };
        for (const [k, v] of Object.entries(inflight)) {
          if (!v || now - (v.startMs || 0) > 7200_000) delete inflight[k];
        }
        const tmp = inflightFile + ".tmp." + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(inflight));
        fs.renameSync(tmp, inflightFile);
      } else if (event === "PostInvocation") {
        const entry = inflight[convId];
        if (entry && entry.startMs) {
          const latencyMs = now - entry.startMs;
          // Only record turns that did not execute long tools inside (or record as turn wall time)
          if (latencyMs > 50 && latencyMs < 300_000) {
            const rec = {
              conversationId: convId,
              initialNumSteps: entry.initialNumSteps,
              invocationNum: entry.invocationNum,
              startMs: entry.startMs,
              endMs: now,
              latencyMs,
              modelName: payload.modelName || entry.modelName || ""
            };
            fs.appendFileSync(logFile, JSON.stringify(rec) + "\n");
          }
          delete inflight[convId];
          const tmp = inflightFile + ".tmp." + process.pid;
          fs.writeFileSync(tmp, JSON.stringify(inflight));
          fs.renameSync(tmp, inflightFile);
        }
      }
    }
  } catch (_) {}
  process.stdout.write("{}");
});
' "$DATA_DIR" 2>/dev/null || printf '{}'
