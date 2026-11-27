---
name: context-monitor
description: Open or refresh the Context Monitor dashboard in the Antigravity side pane to inspect the current session's context window usage, cache hit rate, per-category token breakdown, and largest context-consuming steps.
---

# Context Monitor

Use the `open_context_monitor` MCP tool from the `context-monitor_monitor` server whenever the user asks to inspect their session's context window, token usage, cache hit rate, or per-part context breakdown.

- Pass `conversation_id` if you know the current conversation ID (otherwise omit it to automatically display the active / most recent session).
- Calling `open_context_monitor` opens or updates the interactive **Context Monitor** panel in the side pane (`aux_pane`) and also returns a concise text summary of the current context usage.
