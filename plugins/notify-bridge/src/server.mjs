import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  clearHistory,
  detectScreenState,
  dispatchNotification,
  loadConfig,
  readHistory,
  saveConfig,
} from './notifier.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

let dataDir = path.join(PLUGIN_ROOT, '.data');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--data-dir' && process.argv[i + 1]) dataDir = process.argv[++i];
  else if (process.argv[i].startsWith('--data-dir=')) dataDir = process.argv[i].slice('--data-dir='.length);
}

const APP_URI = 'ui://notify-bridge/app.html';
const APP_HTML_PATH = process.env.NOTIFY_BRIDGE_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

let htmlCache = { text: null, mtimeMs: 0 };
function readAppHtml() {
  const mtimeMs = fs.statSync(APP_HTML_PATH).mtimeMs;
  if (htmlCache.text && htmlCache.mtimeMs === mtimeMs) return htmlCache.text;
  htmlCache = { text: fs.readFileSync(APP_HTML_PATH, 'utf8'), mtimeMs };
  return htmlCache.text;
}

function buildState() {
  const config = loadConfig(dataDir);
  const history = readHistory(dataDir, 30);
  const screen = detectScreenState();
  const configuredChannels = [
    config.channels.feishu.enabled && config.channels.feishu.webhookUrl ? 'feishu' : null,
    config.channels.bark.enabled && config.channels.bark.endpoint ? 'bark' : null,
    config.channels.webhook.enabled && config.channels.webhook.url ? 'webhook' : null,
  ].filter(Boolean);

  return {
    ok: true,
    platform: process.platform,
    screen,
    configuredChannels,
    config,
    history,
  };
}

const server = new Server(
  { name: 'notify-bridge', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Notify Bridge',
      description: 'Configure Feishu/Lark Bot, Bark & Webhook mobile push notifications and view delivery history.',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) throw new Error(`Unknown URI: ${req.params.uri}`);
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: readAppHtml(),
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'open_notify_bridge',
      title: 'Notify Bridge',
      description:
        'Open Notify Bridge to configure Feishu/Lark Bot, Bark, or custom webhook mobile push notifications for long-running tasks, test delivery, and view notification logs.',
      inputSchema: { type: 'object', properties: {} },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Notify Bridge' },
            { type: 'global', title: 'Notify Bridge' },
          ],
        },
      },
    },
    {
      name: 'send_mobile_notification',
      title: 'Send Mobile Notification',
      description:
        'Immediately push a formatted notification card (Feishu/Lark Bot / Bark / Webhook) to the user phone. Useful for long-running task milestones or alerts.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short notification title.' },
          body: { type: 'string', description: 'Markdown message body summarizing progress or results.' },
          status: { type: 'string', enum: ['success', 'info', 'warning', 'error'], description: 'Card color/severity.' },
          project: { type: 'string', description: 'Optional project or repo name.' },
        },
        required: ['title', 'body'],
      },
    },
    {
      name: 'app_get_state',
      title: 'Get Notify Bridge State (App)',
      description: 'App-only tool returning current channel config, rules, screen state, and delivery log.',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_save_config',
      title: 'Save Notify Bridge Config (App)',
      description: 'App-only tool to persist notification rules and channel credentials locally (0600).',
      inputSchema: { type: 'object', properties: { config: { type: 'object' } }, required: ['config'] },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_send_test',
      title: 'Send Test Notification (App)',
      description: 'App-only tool to dispatch a test card to all enabled channels.',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_clear_history',
      title: 'Clear Delivery History (App)',
      description: 'App-only tool to clear notification delivery logs.',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  if (name === 'open_notify_bridge' || name === 'app_get_state') {
    const st = buildState();
    return {
      content: [
        {
          type: 'text',
          text: `Notify Bridge: ${st.config.enabled ? 'Enabled' : 'Paused'} | Active Channels: ${st.configuredChannels.join(', ') || 'None (please configure Feishu Webhook)'} | Min Duration: ${st.config.rules.minDurationSec}s`,
        },
      ],
      structuredContent: st,
    };
  }

  if (name === 'send_mobile_notification') {
    const res = await dispatchNotification(
      dataDir,
      {
        title: String(args.title || 'Antigravity 进度通知'),
        body: String(args.body || ''),
        status: ['success', 'info', 'warning', 'error'].includes(args.status) ? args.status : 'info',
        project: String(args.project || ''),
      },
      { source: 'agent_tool' }
    );
    return {
      isError: !res.ok,
      content: [{ type: 'text', text: res.ok ? `Sent mobile notification via ${res.results.filter((r) => r.ok).map((r) => r.channel).join(', ')}.` : `Failed: ${res.error}` }],
      structuredContent: { ...buildState(), sendResult: res },
    };
  }

  if (name === 'app_save_config') {
    saveConfig(dataDir, args.config || {});
    const st = buildState();
    return { content: [{ type: 'text', text: 'Saved Notify Bridge configuration.' }], structuredContent: st };
  }

  if (name === 'app_send_test') {
    const res = await dispatchNotification(
      dataDir,
      {
        title: 'Antigravity 测试通知 · 连接成功',
        status: 'success',
        project: 'Notify Bridge',
        model: 'test-probe',
        durationSec: 42,
        tokensText: '12.4K tok · 3 轮 / 5 工具',
        promptSnippet: '这是一条来自 Antigravity Notify Bridge 的飞书手机端连通性测试卡片。',
        body: '**🎉 恭喜！手机推送链路已打通。**\n\n- 长程任务跑完或报错时，将通过 `<5ms` 非阻塞 `Stop` Hook 自动推送到你手机\n- 建议在 Antigravity **Settings → App Settings** 开启 **Keep computer awake**，息屏不中断任务',
        reason: 'TEST_PING',
      },
      { source: 'test_button' }
    );
    return {
      content: [{ type: 'text', text: res.ok ? 'Test notification sent.' : `Test failed: ${res.error}` }],
      structuredContent: { ...buildState(), testResult: res },
    };
  }

  if (name === 'app_clear_history') {
    clearHistory(dataDir);
    return { content: [{ type: 'text', text: 'Cleared history.' }], structuredContent: buildState() };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
});

await server.connect(new StdioServerTransport());
setTimeout(() => { try { readAppHtml(); } catch {} }, 60);
