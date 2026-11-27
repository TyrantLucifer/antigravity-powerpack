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
import { getSessionExcerpt, searchSessions } from './searcher.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

const APP_URI = 'ui://session-time-machine/app.html';
const APP_HTML_PATH = process.env.SESSION_TIME_MACHINE_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function sourceTag(src) {
  if (src === 'codex') return '[Codex] ';
  if (src === 'claude') return '[Claude] ';
  return '[AGY] ';
}

function buildTextSummary(data) {
  const sc = data.sourceCounts || {};
  const breakdown = `AGY ${sc.antigravity ?? 0}, Codex ${sc.codex ?? 0}, Claude ${sc.claude ?? 0}`;
  if (!data.query) {
    const lines = [
      `Session Time Machine: indexed ${data.totalSessions} historical sessions (${breakdown}).`,
      'Recent sessions:',
      ...(data.recentSessions || []).slice(0, 6).map((s) => `- ${sourceTag(s.source)}${s.title} (${s.id.slice(0, 14)}, ${s.turns} turns)`),
    ];
    return lines.join('\n');
  }
  const lines = [
    `Session Time Machine search "${data.query}" (source=${data.source || 'all'}, role=${data.role}): ${data.matchedCount} matches across ${data.totalSessions} sessions (${breakdown}).`,
    ...(data.results || [])
      .slice(0, 5)
      .map((r) => `- ${sourceTag(r.source)}[${r.sessionTitle}] #${r.stepIndex} (${r.role}): ${r.snippet.replace(/\s+/g, ' ').slice(0, 140)}`),
  ];
  return lines.join('\n');
}

const server = new Server(
  { name: 'session-time-machine', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Session Time Machine',
      description: 'Cross-session full-text search and memory attachment UI.',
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
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'open_session_time_machine',
      title: 'Session Time Machine',
      description:
        'Open Session Time Machine to search across all historical Antigravity, Codex, and Claude Code conversations, files, commands, and decisions, and attach past snippets into the active chat.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional search keywords.' },
          source: {
            type: 'string',
            enum: ['all', 'antigravity', 'codex', 'claude'],
            description: 'Optional filter by agent source (default: all).',
          },
          role: {
            type: 'string',
            enum: ['all', 'decisions', 'user', 'assistant', 'tools', 'files'],
            description: 'Optional filter by step category.',
          },
          days: { type: 'number', description: 'Optional lookback window in days (0 = all time).' },
        },
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Session Time Machine' },
            { type: 'global', title: 'Session Time Machine' },
          ],
        },
      },
    },
    {
      name: 'app_search_sessions',
      title: 'Search Sessions (App)',
      description: 'App-only tool for live full-text search across historical sessions.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          source: { type: 'string', enum: ['all', 'antigravity', 'codex', 'claude'] },
          role: { type: 'string', enum: ['all', 'decisions', 'user', 'assistant', 'tools', 'files'] },
          days: { type: 'number' },
          limit: { type: 'number' },
        },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_get_excerpt',
      title: 'Get Session Excerpt (App)',
      description: 'App-only tool to fetch surrounding steps and Markdown context for a historical session.',
      inputSchema: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string' },
          step_index: { type: 'number' },
          radius: { type: 'number' },
        },
        required: ['conversation_id'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'open_session_time_machine' || name === 'app_search_sessions') {
    const data = await searchSessions({
      query: args.query,
      source: args.source,
      role: args.role,
      days: args.days,
      limit: args.limit,
    });
    return {
      content: [{ type: 'text', text: buildTextSummary(data) }],
      structuredContent: data,
    };
  }

  if (name === 'app_get_excerpt') {
    const data = await getSessionExcerpt(
      String(args.conversation_id || ''),
      typeof args.step_index === 'number' ? args.step_index : null,
      typeof args.radius === 'number' ? args.radius : 3
    );
    return {
      content: [{ type: 'text', text: data.ok ? data.markdown : data.error }],
      structuredContent: data,
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
setTimeout(() => { try { readAppHtml(); searchSessions({}).catch(() => {}); } catch {} }, 150);
