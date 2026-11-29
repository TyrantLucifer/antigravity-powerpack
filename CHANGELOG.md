# Changelog

All notable changes to **Antigravity Powerpack** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.2] - 2026-11-29

### Fixed — Notify Bridge (`notify-bridge` v1.1.1)

- **Fixed Save Config Reverting Form Edits**: Fixed a critical UI bug where clicking **Save Config** re-rendered the DOM before reading form inputs, reverting checkbox and input changes (making it impossible to toggle off the master switch or channel switches).
- **One-Click Pause / Resume & Instant Switch Persistence**: Added a dedicated top-bar **Pause / Resume** button, made toggling the master switch or channel enable switches persist immediately on change, isolated toast notifications into `#toastSlot` so auto-dismiss never clobbers unsaved form edits, and ensured `dispatchNotification` respects `enabled: false` across all non-test sources.

## [1.3.1] - 2026-11-28

### Improved — Notify Bridge (`notify-bridge` v1.1.0)

- **Feishu Card JSON Schema 2.0 Full Markdown + Native Tables**: Upgraded interactive cards to `schema: "2.0"` (`body.elements` + header `subtitle`), natively rendering Markdown headings, fenced code blocks, lists, blockquotes, and automatically converting GFM pipe tables into native Feishu Schema 2.0 `tag: "table"` (`data_type: "lark_md"`) components.
- **Smart Auto-Chunking (`1/N`, `2/N`, …)**: Long Agent replies are automatically split along safe Markdown boundaries (never breaking mid-code-fence or mid-table, reopening fences and repeating table headers if needed) and delivered sequentially so mobile users receive 100% of the reply without truncation.
- **One-Tap Mobile Reply (Remote Control Button)**: Added an optional bottom CTA button on the final card that opens Antigravity Remote Control directly on mobile (or deep-links to the exact conversation when Instance ID is configured).

## [1.3.0] - 2026-11-28

### Added — Notify Bridge (`notify-bridge`)

Expanded **Antigravity Powerpack** to **11 plugins** with mobile push notifications for long-running tasks:

- **Feishu / Lark Custom Bot v2 Interactive Cards**: Sends color-coded cards (green completed / red error / orange limit / blue progress) containing project name, duration, model, token usage, original prompt snippet, and Markdown reply summary, with optional HMAC-SHA256 signature verification and `@all` support.
- **Zero-Lag Non-Blocking `Stop` Hook**: `bin/on_stop.sh` forks a detached Node sender and returns `{"decision":"allow"}` immediately (`< 10ms`) so slow networks never stall Antigravity.
- **Smart Anti-Disturb Rules**: Configurable minimum task duration threshold, macOS screen-off / `HIDIdleTime` away detection (only buzz your phone when you step away or lock your screen), error bypass, and cancel filtering.
- **Multi-Channel & Agent Tool**: Built-in support for Bark (iOS) and Slack/DingTalk/JSON webhooks, plus `send_mobile_notification` MCP tool so Agents can push mid-task milestone cards on demand.

## [1.2.0] - 2026-11-28

### Improved — Context Monitor (`context-monitor`)

- **Detailed Turn & Tool Analytics**: Added full-session counters for human dialogue turns (`userTurns`), model invocation turns (`modelTurns`, split into text replies vs. tool-only turns), tool-calling turns (`toolCallTurns`), total tool calls, average parallel batching (`avgToolsPerCallTurn`), peak parallel tools, and tool error counts.
- **Tool Distribution Panel**: Upgraded the Tools tab with a multi-color stacked distribution bar, one-click toggle between **By Call Count (%)** and **By Context Token Share (%)**, per-tool average tokens/call, triggered turns, and error badges.
- **Session Real-Time Token Totals**: Promoted live cumulative session totals (`sessionTotalTokens`, uncached input, cache read, output, estimated cost & cache savings) directly into the hero panel alongside the active context window gauge.
- **Account-Wide Token Usage Panel**: Added a dedicated multi-period local account token usage card (`5h` / `Today` / `Week` / `Month` / `All-Time`) with per-model breakdown and editable quota warning bars.
- **Extreme Performance**: Added computed session-analysis caching, per-file incremental account aggregation caching, 60s static-hints caching, single-delegated frontend event handling, and visibility-aware auto-refresh (`< 2ms` warm latency).

## [1.1.0] - 2026-11-27

### Added

Expanded **Antigravity Powerpack** from 6 to **10 plugins**, engineered with performance-first caching, single-delegated event loops, zero-hook overhead, and visibility-aware rendering:

- **Command & API Lab (`command-api-lab`)** — Parameterized HTTP API (`fetch`) & non-blocking CLI (`spawn`) workbench with `mtime`-cached history harvesting (`curl` + shell commands), bounded `<2ms` LCS response diffing, and one-click Agent troubleshooting handoff.
- **Model Arena (`model-arena`)** — Concurrent multi-model PK arena (`Promise.all` via `ConversationService`), live side-by-side latency/tok/s/cost comparison, blind-test voting with persistent model win-rate leaderboard, and one-click winner adoption (`updateModelContext`).
- **Prompt Deck (`prompt-deck`)** — Stream-Deck-style parameterized prompt launcher with 8 built-in engineering templates, `{{var:default}}` & `{{var|optA|optB}}` form controls, targeted `<0.1ms` live preview updates, history prompt mining, and send/attach/background dispatch.
- **Agent Pet (`agent-pet`)** — Zero-hook pixel-art cyber companion on a battery-friendly 10 FPS HTML5 Canvas (3 species × 4 evolution stages, auto-pauses when hidden) driven by real tokens, streak & cache-hit buffs, live typing animations, achievements wall, and built-in Pomodoro timer.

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
