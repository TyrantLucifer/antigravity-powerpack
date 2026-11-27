# Changelog

All notable changes to **Antigravity Powerpack** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-11-27

### Added

Initial public release of the 6-plugin **Antigravity Powerpack** suite:

- **Context Monitor (`context-monitor`)** — Real-time session context window meter, cache hit rate, `/compact` checkpoint awareness, calibrated per-category & per-tool token breakdown, Top-25 largest steps inspector, and growth timeline.
- **Token Analytics (`token-analytics`)** — Day / Week / Month / Year token usage aggregation, GitHub-style 52-week calendar heatmap, session counts, response latency (P50 / P90), estimated TTFT, output speed (tok/s), and customizable USD/CNY cost & cache-savings calculator.
- **Session Time Machine (`session-time-machine`)** — Full-text cross-session search across all historical Antigravity transcripts, files, commands, and decisions, with a Memory Basket that attaches past context directly into the active chat via `updateModelContext` and opens historical files via `toggle-aux-pane`.
- **Agent Kanban (`agent-kanban`)** — Interactive 4-column task board (`Backlog` / `Doing` / `Review` / `Done`) with drag-and-drop, one-click background Agent dispatch (`sendMessage` / `ConversationService`), live linked-session status & cost telemetry, and agent-callable `kanban_upsert_card` tool.
- **Change Radar (`change-radar`)** — Visual Git diff heatmap, static import & AI co-change module impact graph, AI-edited file attribution & risk flags, inline syntax-colored diff viewer, one-click source opening, and targeted Agent code-review dispatch.
- **Skills & MCP Manager (`skills-mcp-manager`)** — Visual control panel for inspecting all Antigravity Skills, MCP servers, Plugins, and Rules, toggling global items on/off, and selectively importing customizations from Codex, Claude Code, and Cursor.
- **Installer & CI** — One-line remote/local `install.sh`, `uninstall.sh`, `scripts/build-all.sh`, and GitHub Actions validation workflow.
