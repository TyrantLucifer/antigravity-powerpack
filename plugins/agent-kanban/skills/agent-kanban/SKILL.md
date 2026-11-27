---
name: agent-kanban
description: Open and manage the Agent Kanban board to organize engineering tasks into Backlog, Doing, Review, and Done columns, dispatch background agent sessions, and track linked conversation telemetry.
---

# Agent Kanban

Use the tools from `agent-kanban_kanban` whenever the user wants to view, organize, or update their Agent Kanban task board:

- `open_agent_kanban`: Opens or refreshes the interactive **Agent Kanban** panel in the side pane (`aux_pane`) or global sidebar (`global`).
- `kanban_upsert_card`: Create a new task card or update an existing card's title, prompt, column (`backlog` | `doing` | `review` | `done`), priority (`P0` | `P1` | `P2`), tags, or linked `conversation_id`.
- After batch-adding or updating cards for the user, call `open_agent_kanban` so the user immediately sees the updated board.
