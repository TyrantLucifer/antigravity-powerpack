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
import { deleteMatch, getArenaState, startArenaMatch, voteWinner } from './arena.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

let dataDir = path.join(PLUGIN_ROOT, '.data');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--data-dir' && process.argv[i + 1]) dataDir = process.argv[++i];
  else if (process.argv[i].startsWith('--data-dir=')) dataDir = process.argv[i].slice('--data-dir='.length);
}

const APP_URI = 'ui://model-arena/app.html';
const APP_HTML_PATH = process.env.MODEL_ARENA_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

const server = new Server(
  { name: 'model-arena', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Model Arena',
      description: 'Side-by-side concurrent multi-model PK arena with blind voting and leaderboard.',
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
      name: 'open_model_arena',
      title: 'Model Arena',
      description: 'Open Model Arena to dispatch one prompt concurrently to multiple models, compare responses/latency/cost side by side, vote in blind mode, and adopt the winner.',
      inputSchema: { type: 'object', properties: {} },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Model Arena' },
            { type: 'global', title: 'Model Arena' },
          ],
        },
      },
    },
    {
      name: 'app_get_arena',
      title: 'Get Arena State (App)',
      description: 'App-only tool to fetch active match live results, history, and leaderboard.',
      inputSchema: { type: 'object', properties: { match_id: { type: 'string' } } },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_start_match',
      title: 'Start Concurrent Model PK (App)',
      description: 'App-only tool to spawn parallel conversations across selected models.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          models: { type: 'array', items: { type: 'string' } },
          blind: { type: 'boolean' },
        },
        required: ['prompt', 'models'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_vote_winner',
      title: 'Vote Match Winner (App)',
      description: 'App-only tool to vote for the winning slot and reveal blind mode.',
      inputSchema: {
        type: 'object',
        properties: { match_id: { type: 'string' }, winner_slot: { type: 'string' } },
        required: ['match_id', 'winner_slot'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_match',
      title: 'Delete Match (App)',
      description: 'App-only tool to remove a match from arena history.',
      inputSchema: { type: 'object', properties: { match_id: { type: 'string' } }, required: ['match_id'] },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  if (name === 'open_model_arena' || name === 'app_get_arena') {
    const data = await getArenaState(dataDir, args.match_id || null);
    return {
      content: [{ type: 'text', text: `Model Arena: ${data.history.length} matches, ${data.availableModels.length} available models.` }],
      structuredContent: data,
    };
  }

  if (name === 'app_start_match') {
    const started = await startArenaMatch(dataDir, {
      prompt: args.prompt,
      models: args.models,
      blind: args.blind,
    });
    if (!started.ok) {
      return { isError: true, content: [{ type: 'text', text: started.error }], structuredContent: started };
    }
    const data = await getArenaState(dataDir, started.matchId);
    return {
      content: [{ type: 'text', text: `Started Arena match ${started.matchId}.` }],
      structuredContent: data,
    };
  }

  if (name === 'app_vote_winner') {
    voteWinner(dataDir, String(args.match_id || ''), String(args.winner_slot || ''));
    const data = await getArenaState(dataDir, String(args.match_id || ''));
    return { content: [{ type: 'text', text: 'Vote recorded.' }], structuredContent: data };
  }

  if (name === 'app_delete_match') {
    deleteMatch(dataDir, String(args.match_id || ''));
    const data = await getArenaState(dataDir, null);
    return { content: [{ type: 'text', text: 'Match deleted.' }], structuredContent: data };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
});

await server.connect(new StdioServerTransport());
