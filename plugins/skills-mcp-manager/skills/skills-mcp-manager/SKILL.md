---
name: skills-mcp-manager
description: Open the interactive Skills & MCP Manager dashboard to inspect all installed Antigravity Skills, MCP servers, Plugins, and Rules, toggle global Skills/MCPs on or off, and selectively import items from Codex, Claude Code, and Cursor.
---

# Skills & MCP Manager

Use the `open_skills_mcp_manager` MCP tool from the `skills-mcp-manager_manager` server whenever the user asks what Skills, MCP servers, Plugins, or Rules are installed in Antigravity, wants to toggle or audit them, or wants to compare and selectively import configurations from Codex, Claude Code, or Cursor.

- Optional argument `tab`: `"skills"` (default), `"mcps"`, `"plugins"`, or `"migrate"`.
- Optional argument `query`: optional keyword filter to apply immediately.
- Calling `open_skills_mcp_manager` opens or updates the interactive **Skills & MCP Manager** panel in the side pane (`aux_pane`) and returns a concise inventory summary.
