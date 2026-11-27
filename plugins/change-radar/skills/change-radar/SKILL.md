---
name: change-radar
description: Open the Change Radar panel in the Antigravity side pane to inspect Git diff heatmaps, module impact graphs, AI-modified files, inline diffs, and select files for targeted code review.
---

# Change Radar

Use `open_change_radar` from the `change-radar_radar` MCP server whenever the user asks to visualize recent code changes, inspect a diff heatmap, see module impact graphs, or interactively select changed files for code review.

- Optional argument `repo_path`: absolute path to a Git repository (omit to auto-detect from the active workspace or recent AI-edited files).
- Optional argument `scope`: `"working"` (default, uncommitted + untracked), `"staged"`, `"last_commit"`, `"branch"` (vs main/master), or `"session"` (files edited by AI in the active/recent session).
- Calling `open_change_radar` opens or updates the interactive **Change Radar** panel in the side pane (`aux_pane`).
