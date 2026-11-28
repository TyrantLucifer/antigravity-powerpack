---
name: notify-bridge
description: Open Notify Bridge to configure Feishu/Lark Bot, Bark, or custom webhook mobile push notifications for long-running tasks, or send an immediate mobile notification card via send_mobile_notification.
---

# Notify Bridge

Use `notify-bridge_bridge` tools whenever the user wants to configure mobile push notifications or send a status update to their phone:

- `open_notify_bridge`: Opens the **Notify Bridge** configuration & delivery log panel in the side pane (`aux_pane`) or left sidebar (`global`).
- `send_mobile_notification`: Proactively push a formatted Feishu/Lark card (or configured channel notification) to the user's phone with a title, status (`success` | `info` | `warning` | `error`), and markdown summary — ideal for milestone updates during long-running tasks.
