<div align="center">

# ⚡ Antigravity Powerpack

**A curated 11-in-1 productivity plugin suite for Google Antigravity.**

Real-time context window visibility, multi-granularity token & cost analytics, cross-session memory search, an AI Agent Kanban board, a Git Change Radar, an HTTP/CLI Lab, a Multi-Model PK Arena, a Stream-Deck Prompt Launcher, a Skills/MCP manager, a pixel-art cyber pet companion, and mobile push notifications via Feishu/Lark Bot — all running 100% locally.

[中文文档](./README.md) · [Changelog](./CHANGELOG.md) · [MIT License](./LICENSE)

[![CI](https://github.com/TyrantLucifer/antigravity-powerpack/actions/workflows/ci.yml/badge.svg)](https://github.com/TyrantLucifer/antigravity-powerpack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)

</div>

---

## Included Plugins

All plugins are built natively on **Antigravity Plugins + MCP Apps (`SEP-1865`) + Lifecycle Hooks** with zero external backends, automatic light/dark theme sync, and both **Side Pane (`aux_pane`)** and **Full-Page Sidebar (`global`)** entrypoints.

| Plugin | Purpose | Highlights |
| :--- | :--- | :--- |
| **[Context Monitor](./plugins/context-monitor)** | Live session context window inspector | Real token counts & cache hit rate, `/compact` checkpoint awareness, calibrated per-category & per-tool breakdown, Top-25 largest steps, and growth timeline |
| **[Token Analytics](./plugins/token-analytics)** | Usage, speed & spend analytics | Day / Week / Month / Year rollups, GitHub-style 52-week heatmap, session counts, P50/P90 latency, estimated TTFT, output speed (tok/s), and customizable USD/CNY pricing with cache savings |
| **[Session Time Machine](./plugins/session-time-machine)** | Cross-session memory search | Full-text search across all past transcripts, decisions, commands, and files; attach past snippets directly into your active chat via `updateModelContext` and jump to source files |
| **[Agent Kanban](./plugins/agent-kanban)** | Visual AI task orchestration | 4-column drag-and-drop board (`Backlog` / `Doing` / `Review` / `Done`), one-click background Agent dispatch, live session status/cost telemetry, and `kanban_upsert_card` tool |
| **[Change Radar](./plugins/change-radar)** | AI diff panorama & code review | Auto-discovers local Git repos, 5 diff scopes, module churn heatmap, static import + AI co-change impact graph, risk flags, inline diff viewer, and targeted Agent code-review dispatch |
| **[Skills & MCP Manager](./plugins/skills-mcp-manager)** | Customization & migration hub | Inspect all Antigravity Skills, MCP servers, Plugins, and Rules, toggle global items, and selectively import from Codex, Claude Code, and Cursor |
| **[Command & API Lab](./plugins/command-api-lab)** | HTTP API & CLI workbench | Auto-harvest `curl` and shell commands from transcripts, run parameterized `{{var}}` templates asynchronously, diff responses, and hand off errors to the Agent |
| **[Model Arena](./plugins/model-arena)** | Concurrent multi-model PK | Dispatch one prompt concurrently across 2–4 models, compare quality/latency/tok/s/cost side by side, vote in blind mode, track win rates, and adopt the winner |
| **[Prompt Deck](./plugins/prompt-deck)** | Stream-Deck prompt launcher | Tactile parameterized prompt tiles with `{{var:default}}` & `{{var\|optA\|optB}}` forms, live preview, history prompt mining, and 1-click send / attach / background dispatch |
| **[Agent Pet](./plugins/agent-pet)** | Pixel-art coding companion | Zero-hook HTML5 Canvas pixel pet (3 species × 4 evolution stages) powered by real tokens, streak & cache-hit buffs, live typing animation, achievements, and Pomodoro timer |
| **[Notify Bridge](./plugins/notify-bridge)** | Mobile push on task completion | Non-blocking `<5ms` `Stop` hook pushes long-running Agent replies, duration & token stats to your phone via Feishu/Lark Bot interactive cards (HMAC-SHA256 supported), Bark, or custom webhooks, with macOS screen-off/idle awareness |

---

## Quick Install

**Prerequisites:** Node.js ≥ 18 (`node` & `npm`) and Google Antigravity.

### One-Line Install (All 6 Plugins)

```bash
curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash
```

Install specific plugins only:

```bash
curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash -s -- context-monitor token-analytics change-radar
```

### Local Clone & Development

```bash
git clone https://github.com/TyrantLucifer/antigravity-powerpack.git
cd antigravity-powerpack
./install.sh
```

### Uninstall

```bash
./uninstall.sh --all
# Add --purge to also delete saved plugin data
```

---

## Local Development & CI

```bash
# Validate all plugin manifests, syntax, and bundle every single-file MCP App UI
./scripts/build-all.sh

# Sync updated plugins to ~/.gemini/config/plugins/
./install.sh <plugin-name>
```

---

## Privacy & Security

- **100% Local**: Reads only your local `~/.gemini/antigravity*/brain/` transcripts and local Git repositories. Nothing is ever sent externally.
- **Strict CSP**: Every UI bundles into a single self-contained HTML artifact (`dist/app.html`) with no third-party CDN requests.
- **Non-intrusive Hooks**: Lifecycle hooks only record lightweight metadata and never modify permission gates or inject model tokens.

## License

[MIT](./LICENSE) © 2026 [TyrantLucifer](https://github.com/TyrantLucifer)
