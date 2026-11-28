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
import { analyzeSession, listSessions, saveSettings } from './analyzer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let dataDir = path.join(PLUGIN_ROOT, '.data');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir' && argv[i + 1]) dataDir = argv[++i];
    else if (argv[i].startsWith('--data-dir=')) dataDir = argv[i].slice('--data-dir='.length);
  }
  return { dataDir };
}

const { dataDir } = parseArgs(process.argv.slice(2));
const APP_URI = 'ui://context-monitor/app.html';
const APP_HTML_PATH = process.env.CONTEXT_MONITOR_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function formatTokens(n) {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function buildTextSummary(data) {
  if (!data.ok) {
    return `Context Monitor: ${data.error || 'Unable to read session transcript.'}`;
  }
  const s = data.summary;
  const ts = s.turnStats;
  const acctToday = data.accountUsage?.periods?.today;
  return [
    `Session: ${data.title} (${data.conversationId.slice(0, 8)}) | Model: ${data.model}`,
    `Context Window: ${formatTokens(s.currentContextTokens)} / ${formatTokens(s.maxContextTokens)} (${s.usagePct}%) | Cache Hit: ${s.cacheHitRate}%`,
    `Session Live Total: ${formatTokens(s.sessionTotalTokens)} (In ${formatTokens(s.cumulativeUncachedInputTokens)} / Cache ${formatTokens(s.cumulativeCacheReadTokens)} / Out ${formatTokens(s.cumulativeOutputTokens)}) | Est ¥${s.sessionEstCostCny}`,
    `Turns: User ${ts.userTurns} | Model ${ts.modelTurns} (Replies ${ts.textReplyTurns}, Tool Turns ${ts.toolCallTurns}) | Tool Calls: ${ts.totalToolCalls}`,
    acctToday ? `Account Today: ${formatTokens(acctToday.totalTokens)} (${acctToday.sessions} sessions, Est ¥${acctToday.estCostCny}) | Compute: ${data.computeMs}ms` : '',
  ].filter(Boolean).join('\n');
}

const server = new Server(
  { name: 'context-monitor', version: '1.2.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Context Monitor Dashboard',
      description: 'Real-time context window, detailed turn/tool distribution, and account token usage dashboard.',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

let htmlCache = { text: null, mtimeMs: 0 };
function readAppHtml() {
  const mtimeMs = fs.statSync(APP_HTML_PATH).mtimeMs;
  if (htmlCache.text && htmlCache.mtimeMs === mtimeMs) return htmlCache.text;
  htmlCache = { text: fs.readFileSync(APP_HTML_PATH, 'utf8'), mtimeMs };
  return htmlCache.text;
}

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) throw new Error(`Unknown resource URI: ${request.params.uri}`);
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
      name: 'open_context_monitor',
      title: 'Context Monitor',
      description:
        'Open or refresh the interactive Context Monitor dashboard in the side pane showing session context window usage, live session totals, detailed turn/tool call distributions, and local account token usage.',
      inputSchema: {
        type: 'object',
        properties: {
          conversation_id: {
            type: 'string',
            description: 'Optional conversation UUID to inspect. Omit for the active or most recently updated session.',
          },
        },
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Context Monitor' },
            { type: 'global', title: 'Context Monitor' },
          ],
        },
      },
    },
    {
      name: 'app_list_sessions',
      title: 'List Sessions (App)',
      description: 'App-only tool to list recent Antigravity sessions and their current context usage.',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'number' } },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_get_session_breakdown',
      title: 'Get Session Breakdown (App)',
      description: 'App-only tool to fetch live token breakdown, turn/tool distributions, timeline, and account usage.',
      inputSchema: {
        type: 'object',
        properties: { conversation_id: { type: 'string' } },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_save_model_limit',
      title: 'Save Model Limit (App)',
      description: 'App-only tool to override max context window size for a model.',
      inputSchema: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          max_tokens: { type: 'number' },
        },
        required: ['model', 'max_tokens'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_save_account_budget',
      title: 'Save Account Token Budget (App)',
      description: 'App-only tool to configure custom account token quota/budget per period (h5, today, week, month).',
      inputSchema: {
        type: 'object',
        properties: {
          period: { type: 'string', enum: ['h5', 'today', 'week', 'month'] },
          budget_tokens: { type: 'number' },
        },
        required: ['period', 'budget_tokens'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'open_context_monitor' || name === 'app_get_session_breakdown') {
    const conversationId = typeof args.conversation_id === 'string' && args.conversation_id.trim()
      ? args.conversation_id.trim()
      : null;
    const data = await analyzeSession(dataDir, conversationId);
    return {
      content: [{ type: 'text', text: buildTextSummary(data) }],
      structuredContent: data,
    };
  }

  if (name === 'app_list_sessions') {
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(50, args.limit) : 25;
    const data = await listSessions(dataDir, limit);
    return {
      content: [{ type: 'text', text: `Found ${data.sessions.length} sessions.` }],
      structuredContent: {
        activeConversationId: data.activeConversationId,
        sessions: data.sessions,
        modelLimits: data.modelLimits,
      },
    };
  }

  if (name === 'app_save_model_limit') {
    const model = String(args.model || '').trim();
    const maxTokens = Number(args.max_tokens);
    if (!model || !Number.isFinite(maxTokens) || maxTokens < 4096) {
      return { isError: true, content: [{ type: 'text', text: 'Invalid model name or max_tokens (>= 4096).' }] };
    }
    const updated = saveSettings(dataDir, { modelLimits: { [model]: Math.round(maxTokens) } });
    return {
      content: [{ type: 'text', text: `Saved limit for ${model}: ${Math.round(maxTokens)} tokens.` }],
      structuredContent: { ok: true, modelLimits: updated.modelLimits },
    };
  }

  if (name === 'app_save_account_budget') {
    const period = String(args.period || '');
    const budget = Number(args.budget_tokens);
    if (!['h5', 'today', 'week', 'month'].includes(period) || !Number.isFinite(budget) || budget < 10_000) {
      return { isError: true, content: [{ type: 'text', text: 'Invalid period or budget_tokens (>= 10000).' }] };
    }
    const updated = saveSettings(dataDir, { accountBudgets: { [period]: Math.round(budget) } });
    return {
      content: [{ type: 'text', text: `Saved account budget for ${period}: ${Math.round(budget)} tokens.` }],
      structuredContent: { ok: true, accountBudgets: updated.accountBudgets },
    };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
// Non-blocking warm-up so first panel open hits hot cache (<2ms)
setTimeout(() => { try { readAppHtml(); analyzeSession(dataDir, null).catch(() => {}); } catch {} }, 80);
