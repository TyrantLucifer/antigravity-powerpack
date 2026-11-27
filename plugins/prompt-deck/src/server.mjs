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
  deleteDeckCard,
  loadDeck,
  mineHistoryPrompts,
  recordDeckUse,
  upsertDeckCard,
} from './deck.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

let dataDir = path.join(PLUGIN_ROOT, '.data');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--data-dir' && process.argv[i + 1]) dataDir = process.argv[++i];
  else if (process.argv[i].startsWith('--data-dir=')) dataDir = process.argv[i].slice('--data-dir='.length);
}

const APP_URI = 'ui://prompt-deck/app.html';
const APP_HTML_PATH = process.env.PROMPT_DECK_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

const server = new Server(
  { name: 'prompt-deck', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Prompt Deck',
      description: 'Parameterized Stream-Deck prompt launcher & history miner.',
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
      name: 'open_prompt_deck',
      title: 'Prompt Deck',
      description: 'Open Prompt Deck to launch reusable parameterized prompts, mine high-value prompts from history, and fire them with one click.',
      inputSchema: { type: 'object', properties: {} },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Prompt Deck' },
            { type: 'global', title: 'Prompt Deck' },
          ],
        },
      },
    },
    {
      name: 'app_get_deck',
      title: 'Get Prompt Deck (App)',
      description: 'App-only tool returning saved prompt cards and mined history prompts.',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_save_card',
      title: 'Save Prompt Card (App)',
      description: 'App-only tool to create or update a prompt card.',
      inputSchema: { type: 'object', properties: { card: { type: 'object' } }, required: ['card'] },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_card',
      title: 'Delete Prompt Card (App)',
      description: 'App-only tool to delete a prompt card.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_record_use',
      title: 'Record Prompt Use (App)',
      description: 'App-only tool to increment usage count on a prompt card.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  if (name === 'open_prompt_deck' || name === 'app_get_deck') {
    const deck = loadDeck(dataDir);
    const mined = mineHistoryPrompts(20);
    return {
      content: [{ type: 'text', text: `Prompt Deck: ${deck.cards.length} cards, ${mined.items.length} mined history prompts (${mined.scanMs}ms).` }],
      structuredContent: { ok: true, deck, mined },
    };
  }

  if (name === 'app_save_card') {
    const { card, deck } = upsertDeckCard(dataDir, args.card || {});
    return {
      content: [{ type: 'text', text: `Saved prompt card "${card.title}".` }],
      structuredContent: { ok: true, card, deck },
    };
  }

  if (name === 'app_delete_card') {
    const deck = deleteDeckCard(dataDir, String(args.id || ''));
    return {
      content: [{ type: 'text', text: `Deleted card ${args.id}.` }],
      structuredContent: { ok: true, deck },
    };
  }

  if (name === 'app_record_use') {
    const deck = recordDeckUse(dataDir, String(args.id || ''));
    return {
      content: [{ type: 'text', text: 'Recorded use.' }],
      structuredContent: { ok: true, deck },
    };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
});

await server.connect(new StdioServerTransport());
