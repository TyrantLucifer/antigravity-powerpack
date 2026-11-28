<div align="center">

# ⚡ Antigravity Powerpack

**一套开箱即用的 Google Antigravity 高阶效率插件全家桶（11 合 1）**

让 Antigravity 拥有 **实时上下文透视、Token 成本与热力图统计、跨会话记忆考古、可视化 AI 任务看板、Git 改动雷达、命令/接口实验台、多模型并发 PK 台、参数化提示词弹药库、Skills/MCP 管理中心、像素风 AI 伴侣宠物与飞书手机端长程任务推送**。

[English README](./README.en.md) · [Changelog](./CHANGELOG.md) · [MIT License](./LICENSE)

[![CI](https://github.com/TyrantLucifer/antigravity-powerpack/actions/workflows/ci.yml/badge.svg)](https://github.com/TyrantLucifer/antigravity-powerpack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Plugins](https://img.shields.io/badge/Plugins-11%20Included-38bdf8.svg)](#插件一览)

</div>

---

## 插件一览

全部插件均基于 **Antigravity 原生插件架构 + MCP Apps (`SEP-1865`) + 生命周期 Hooks** 构建，零外部后端依赖，数据完全留存在本地，自动跟随 Antigravity 亮/暗主题，同时支持 **右侧辅助栏（`aux_pane`）** 与 **左侧全屏栏（`global`）**。

| 插件 | 核心定位 | 亮点能力 |
| :--- | :--- | :--- |
| **[Context Monitor](./plugins/context-monitor)** | 会话上下文窗口监控器 | 实时展示当前会话上下文占用、缓存命中率、`/compact` 压缩点识别、校准后的分类与工具占比拆解、Top 25 最重步骤与增长曲线 |
| **[Token Analytics](./plugins/token-analytics)** | 全量 Token 与成本统计 | 按 **天 / 周 / 月 / 年** 聚合统计、GitHub 风格 52 周热力图、会话数、响应延迟（P50/P90）、首字延迟估算、输出速度（tok/s）与可自定义单价/汇率换算（含缓存节省额） |
| **[Session Time Machine](./plugins/session-time-machine)** | 跨会话考古与记忆挂载 | 全文检索所有历史会话的讨论、架构决策、命令与文件；支持 **记忆挂载篮** 一键把历史结论注入当前对话上下文（`updateModelContext`）并一键打开历史源码文件 |
| **[Agent Kanban](./plugins/agent-kanban)** | 可视化 AI 任务派单看板 | `待办 / 进行中 / 待验收 / 已完成` 四列拖拽看板；卡片一键后台派发新 Agent 会话（`sendMessage` / `ConversationService`），实时回显关联会话运行状态、轮次与估算费用 |
| **[Change Radar](./plugins/change-radar)** | AI 改动全景图 & Review 面板 | 自动发现本地 Git 仓库，支持 5 种 Diff 范围、模块改动热力图、静态依赖与 AI 协同改动影响图、风险标签、内联高亮 Diff、勾选文件一键发回 Agent 精准复核 |
| **[Skills & MCP Manager](./plugins/skills-mcp-manager)** | 扩展资产管理 & 迁移中心 | 可视化查看全部 Antigravity Skills / MCP Servers / Plugins / Rules，一键开关全局项，并支持从 Codex、Claude Code、Cursor 选择性迁移导入 |
| **[Command & API Lab](./plugins/command-api-lab)** | 命令/接口实验台 + 历史提取 | 自动从历史会话捞出跑通的 `curl` / CLI 命令，支持 `{{var}}` 变量模板、原生异步执行、两次返回行级 Diff 对比及一键挂载报错给 Agent 排查 |
| **[Model Arena](./plugins/model-arena)** | 多模型同题并发 PK 台 | 同一 Prompt 并发拉起 2~4 个模型作答，实时对比回复、耗时/输出速度与费用；支持 **盲测模式投票**、个人胜率排行榜与一键采纳最佳方案 |
| **[Prompt Deck](./plugins/prompt-deck)** | 参数化提示词弹药库 | Stream Deck 风格卡片网格，内置 8 套工程模板，支持 `{{var:默认值}}` 与 `{{var\|选项A\|选项B}}` 表单、历史高频指令挖掘及一键发送/挂载/后台执行 |
| **[Agent Pet](./plugins/agent-pet)** | 像素风 AI 伴侣宠物（彩蛋） | 纯 Canvas 低功耗像素宠物（3 物种 × 4 进化阶段），零 Hook 读取真实 Token/缓存命中率/连签数据驱动升级、Agent 编码时联动敲键盘动画，内置番茄专注钟与成就墙 |
| **[Notify Bridge](./plugins/notify-bridge)** | 长程任务手机推送桥（飞书 / Bark） | 跑长程任务息屏离开时，通过 `<5ms` 非阻塞 `Stop` Hook 自动把 Agent 完整回复与耗时/Token 以**飞书交互卡片**（支持 HMAC 签名校验）推送到手机，支持 macOS 息屏/空闲防打扰与 Bark/钉钉/Slack 扩展 |

---

## 快速安装

### 环境要求

- **Node.js ≥ 18**（含 `npm`）
- **Google Antigravity**（桌面端 Antigravity 2.0 / IDE / CLI）

### 方式一：一行命令远程安装（推荐）

安装全部 6 个插件到 `~/.gemini/config/plugins/`：

```bash
curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash
```

或者只安装你想要的几个插件：

```bash
curl -fsSL https://raw.githubusercontent.com/TyrantLucifer/antigravity-powerpack/main/install.sh | bash -s -- context-monitor token-analytics change-radar
```

### 方式二：Clone 到本地安装（适合二次开发与版本管理）

```bash
git clone https://github.com/TyrantLucifer/antigravity-powerpack.git
cd antigravity-powerpack

# 安装全部 6 个插件
./install.sh

# 或仅安装/更新指定插件
./install.sh context-monitor agent-kanban
```

### 卸载

```bash
# 卸载全部插件（默认保留用户持久化配置与看板数据）
./uninstall.sh --all

# 卸载指定插件并清空插件数据
./uninstall.sh --purge agent-kanban
```

---

## 怎么打开使用

安装脚本会自动完成依赖安装、单文件 UI 构建并放入 `~/.gemini/config/plugins/<插件名>/`，Antigravity 会自动发现并热加载：

1. **右侧辅助栏（推荐）**：点击聊天窗口右侧辅助栏顶部的 **`+`** 按钮，直接选择对应插件（在右侧栏打开可完整体验「一键挂载上下文」「一键打开源码文件」「原生后台派发会话」等宿主联动能力）。
2. **左侧全屏边栏**：从左侧栏直接点击打开，宽屏查看热力图、看板和模块依赖图更舒展。
3. **对话内唤起**：每个插件都自带同名 Skill，直接在对话里说例如 *“打开 Context Monitor”*、*“用 Change Radar 看看改了哪些高风险文件”* 即可自动拉起并更新面板。

---

## 架构与隐私说明

- **100% 本地运行**：所有分析均直接读取本地 `~/.gemini/antigravity*/brain/` 会话轨迹与本地 Git 仓库，**不会上传任何代码或日志到第三方服务器**。
- **CSP 沙箱隔离**：每个插件的 UI 均通过 `esbuild` 打包为单个自包含 HTML 文档（`dist/app.html`），符合 Antigravity MCP Apps 默认严格 CSP 策略。
- **零侵入 Hooks**：`context-monitor`、`token-analytics`、`change-radar` 仅在 `SessionStart` / `PreInvocation` / `PostInvocation` 轻量记录会话与工作区元信息，不拦截权限策略、不向模型注入额外 Token。

---

## 版本维护与开发指南

```bash
# 本地修改任意插件后，一键校验所有插件清单、语法并构建 UI
./scripts/build-all.sh

# 将修改后的指定插件同步部署到本机 Antigravity 立即生效
./install.sh context-monitor
```

建议版本发布流程：

1. 更新对应插件目录内 `plugin.json` 与 `package.json` 的 `version` 字段，并在 [CHANGELOG.md](./CHANGELOG.md) 记录变更。
2. 运行 `./scripts/build-all.sh` 确保全量校验通过。
3. 提交并打语义化标签推送（例如 `git tag v1.1.0 && git push origin main --tags`），用户即可通过 `AGY_POWERPACK_REF=v1.1.0` 锁定版本安装。

---

## License

[MIT](./LICENSE) © 2026 [TyrantLucifer](https://github.com/TyrantLucifer)
