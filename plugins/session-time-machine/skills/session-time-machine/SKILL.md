---
name: session-time-machine
description: Search across all historical Antigravity, Codex, and Claude Code conversations, past architecture decisions, commands, and modified files, and open the Session Time Machine panel to attach past context into the current chat.
---

# Session Time Machine

Use the `open_session_time_machine` MCP tool from the `session-time-machine_search` server whenever the user wants to search past sessions (including historical Codex and Claude Code conversations), recall previous architecture decisions, find which session touched a file, or pull historical conversation context into the current session.

- Optional argument `query`: keyword or phrase to search immediately.
- Optional argument `source`: `"all"` (default), `"antigravity"`, `"codex"`, or `"claude"`.
- Optional argument `role`: `"all"`, `"decisions"`, `"user"`, `"assistant"`, `"tools"`, or `"files"`.
- Calling `open_session_time_machine` opens or updates the interactive **Session Time Machine** panel in the side pane (`aux_pane`) and also returns top matching snippets.
