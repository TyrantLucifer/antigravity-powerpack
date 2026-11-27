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
    if (argv[i] === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (argv[i].startsWith('--data-dir=')) {
      dataDir = argv[i].slice('--data-dir='.length);
    }
  }
  return { dataDir };
}

const { dataDir } = parseArgs(process.argv.slice(2));
const APP_URI = 'ui://context-monitor/app.html';
const APP_HTML_PATH = process.env.CONTEXT_MONITOR_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function formatTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function buildTextSummary(data) {
  if (!data.ok) {
    return `Context Monitor: ${data.error || 'Unable to read session transcript.'}`;
  }
  const s = data.summary;
  const topCats = data.categories
    .slice(0, 4)
    .map((c) => `${c.shortLabel}: ${formatTokens(c.tokens)} (${c.shareOfContextPct}%)`)
    .join(', ');
  return [
    `Session: ${data.title} (${data.conversationId.slice(0, 8)})`,
    `Model: ${data.model}`,
    `Context Window: ${formatTokens(s.currentContextTokens)} / ${formatTokens(s.maxContextTokens)} (${s.usagePct}%) | Cache Hit: ${s.cacheHitRate}%`,
    `Breakdown: ${topCats}`,
  ].join('\n');
}

const server = new Server(
  {
    name: 'context-monitor',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: APP_URI,
        name: 'Context Monitor Dashboard',
        description: 'Interactive context window and per-category token breakdown viewer.',
        mimeType: 'text/html;profile=mcp-app',
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

let htmlCache = { text: null, mtimeMs: 0 };
function readAppHtml() {
  const mtimeMs = fs.statSync(APP_HTML_PATH).mtimeMs;
  if (htmlCache.text && htmlCache.mtimeMs === mtimeMs) return htmlCache.text;
  htmlCache = { text: fs.readFileSync(APP_HTML_PATH, 'utf8'), mtimeMs };
  return htmlCache.text;
}

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = readAppHtml();
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: html,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'open_context_monitor',
        title: 'Context Monitor',
        description:
          'Open or refresh the interactive Context Monitor dashboard in the side pane showing session context window usage, cache hit rate, and calibrated per-part token breakdown.',
        inputSchema: {
          type: 'object',
          properties: {
            conversation_id: {
              type: 'string',
              description:
                'Optional conversation UUID to inspect. Omit to inspect the currently active or most recently updated session.',
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: APP_URI,
          },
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
          properties: {
            limit: { type: 'number', description: 'Maximum sessions to return (default 25).' },
          },
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'app_get_session_breakdown',
        title: 'Get Session Breakdown (App)',
        description: 'App-only tool to fetch live token breakdown and timeline for a session.',
        inputSchema: {
          type: 'object',
          properties: {
            conversation_id: {
              type: 'string',
              description: 'Optional conversation UUID. Omit for active/latest session.',
            },
          },
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'app_save_model_limit',
        title: 'Save Model Limit (App)',
        description: 'App-only tool to override the max context window size for a model.',
        inputSchema: {
          type: 'object',
          properties: {
            model: { type: 'string', description: 'Model name to configure.' },
            max_tokens: { type: 'number', description: 'Max context window size in tokens.' },
          },
          required: ['model', 'max_tokens'],
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
    ],
  };
});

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
      structuredContent: data,
    };
  }

  if (name === 'app_save_model_limit') {
    const model = String(args.model || '').trim();
    const maxTokens = Number(args.max_tokens);
    if (!model || !Number.isFinite(maxTokens) || maxTokens < 4096) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Invalid model name or max_tokens (must be >= 4096).' }],
      };
    }
    const updated = saveSettings(dataDir, { modelLimits: { [model]: Math.round(maxTokens) } });
    return {
      content: [{ type: 'text', text: `Saved limit for ${model}: ${Math.round(maxTokens)} tokens.` }],
      structuredContent: { ok: true, modelLimits: updated.modelLimits },
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
setTimeout(() => { try { readAppHtml(); analyzeSession(dataDir, null).catch(() => {}); } catch {} }, 100);
