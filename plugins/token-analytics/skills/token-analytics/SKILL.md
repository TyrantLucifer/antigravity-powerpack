---
name: token-analytics
description: Open the Token Analytics dashboard to inspect daily, weekly, monthly, and yearly token usage, calendar heatmap, session counts, response latency, output speed, and estimated cost.
---

# Token Analytics

Use the `open_token_analytics` MCP tool from the `token-analytics_analytics` server whenever the user asks to view their token usage history, daily/weekly/monthly/yearly consumption, heatmap, session count, output speed, latency, or estimated spend.

- Optional argument `granularity`: `"day"`, `"week"`, `"month"`, or `"year"` (default `"day"`).
- Calling `open_token_analytics` opens or updates the interactive **Token Analytics** dashboard in the side pane (`aux_pane`) and returns a concise usage & cost summary.
