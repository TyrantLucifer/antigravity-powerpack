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
  deleteLabCard,
  diffOutputs,
  harvestHistoryCommands,
  loadLab,
  runLabCard,
  upsertLabCard,
} from './lab.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

let dataDir = path.join(PLUGIN_ROOT, '.data');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--data-dir' && process.argv[i + 1]) dataDir = process.argv[++i];
  else if (process.argv[i].startsWith('--data-dir=')) dataDir = process.argv[i].slice('--data-dir='.length);
}

const APP_URI = 'ui://command-api-lab/app.html';
const APP_HTML_PATH = process.env.COMMAND_API_LAB_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

const server = new Server(
  { name: 'command-api-lab', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Command & API Lab',
      description: 'Parameterized HTTP API & CLI command workbench with history harvester and response diff.',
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
        text: fs.readFileSync(APP_HTML_PATH, 'utf8'),
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'open_command_api_lab',
      title: 'Command & API Lab',
      description: 'Open Command & API Lab to run parameterized HTTP APIs and CLI commands, harvest commands from past sessions, and diff responses.',
      inputSchema: { type: 'object', properties: {} },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Command & API Lab' },
            { type: 'global', title: 'Command & API Lab' },
          ],
        },
      },
    },
    {
      name: 'app_get_lab',
      title: 'Get Lab State (App)',
      description: 'App-only tool returning saved cards and recently harvested history commands.',
      inputSchema: { type: 'object', properties: { harvest: { type: 'boolean' } } },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_save_card',
      title: 'Save Lab Card (App)',
      description: 'App-only tool to create or update an HTTP or CLI lab card.',
      inputSchema: { type: 'object', properties: { card: { type: 'object' } }, required: ['card'] },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_card',
      title: 'Delete Lab Card (App)',
      description: 'App-only tool to delete a lab card.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_run_card',
      title: 'Run Lab Card (App)',
      description: 'App-only tool to execute an HTTP request or CLI command with variable interpolation.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, vars: { type: 'object' } },
        required: ['id'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_diff_runs',
      title: 'Diff Two Runs (App)',
      description: 'App-only tool to compute line-by-line diff between two saved run outputs.',
      inputSchema: {
        type: 'object',
        properties: { card_id: { type: 'string' }, prev_run_id: { type: 'string' }, next_run_id: { type: 'string' } },
        required: ['card_id', 'prev_run_id', 'next_run_id'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  if (name === 'open_command_api_lab' || name === 'app_get_lab') {
    const lab = loadLab(dataDir);
    const harvested = harvestHistoryCommands(35);
    return {
      content: [{ type: 'text', text: `Command & API Lab: ${lab.cards.length} saved cards, ${harvested.items.length} harvested history commands (${harvested.scanMs}ms).` }],
      structuredContent: { ok: true, lab, harvested },
    };
  }

  if (name === 'app_save_card') {
    const { card, lab } = upsertLabCard(dataDir, args.card || {});
    return {
      content: [{ type: 'text', text: `Saved card "${card.name}".` }],
      structuredContent: { ok: true, card, lab },
    };
  }

  if (name === 'app_delete_card') {
    const lab = deleteLabCard(dataDir, String(args.id || ''));
    return {
      content: [{ type: 'text', text: `Deleted card ${args.id}.` }],
      structuredContent: { ok: true, lab },
    };
  }

  if (name === 'app_run_card') {
    const res = await runLabCard(dataDir, String(args.id || ''), args.vars || {});
    return {
      isError: !res.ok,
      content: [{ type: 'text', text: res.ok ? `Executed (${res.run.statusText}, ${res.run.durationMs}ms)` : res.error }],
      structuredContent: res,
    };
  }

  if (name === 'app_diff_runs') {
    const lab = loadLab(dataDir);
    const card = lab.cards.find((c) => c.id === args.card_id);
    const rPrev = card?.runs?.find((r) => r.id === args.prev_run_id);
    const rNext = card?.runs?.find((r) => r.id === args.next_run_id);
    if (!rPrev || !rNext) {
      return { isError: true, content: [{ type: 'text', text: 'Runs not found for diff.' }] };
    }
    const diff = diffOutputs(rPrev.output || rPrev.error, rNext.output || rNext.error);
    return {
      content: [{ type: 'text', text: `Diff: +${diff.added} / -${diff.removed}` }],
      structuredContent: { ok: true, diff },
    };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
});

await server.connect(new StdioServerTransport());
