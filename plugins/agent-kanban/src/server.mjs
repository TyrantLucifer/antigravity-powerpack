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
  deleteCard,
  dispatchCardViaService,
  getEnrichedBoard,
  upsertCard,
} from './store.mjs';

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
const APP_URI = 'ui://agent-kanban/app.html';
const APP_HTML_PATH = process.env.AGENT_KANBAN_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function buildBoardSummary(board) {
  const c = board.counts;
  const lines = [
    `Agent Kanban: Backlog ${c.backlog} | Doing ${c.doing} (${board.runningAgents} running) | Review ${c.review} | Done ${c.done}`,
  ];
  for (const card of board.cards.slice(0, 8)) {
    const sess = card.session ? ` [${card.session.runState}, ${card.session.turns} turns, ¥${card.session.estCostCny}]` : '';
    lines.push(`- [${card.column}/${card.priority}] ${card.title} (id=${card.id})${sess}`);
  }
  return lines.join('\n');
}

const server = new Server(
  { name: 'agent-kanban', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Agent Kanban Board',
      description: 'Interactive task board for orchestrating background Antigravity agents.',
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
      name: 'open_agent_kanban',
      title: 'Agent Kanban',
      description:
        'Open or refresh the interactive Agent Kanban board to organize Backlog/Doing/Review/Done cards, dispatch background agent sessions, and track live status and token cost.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Agent Kanban' },
            { type: 'global', title: 'Agent Kanban' },
          ],
        },
      },
    },
    {
      name: 'kanban_upsert_card',
      title: 'Create or Update Kanban Card',
      description:
        'Create a new task card or update an existing card on the Agent Kanban board (title, prompt, column, priority, tags, linked conversationId).',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing card ID to update; omit to create a new card.' },
          title: { type: 'string', description: 'Short card title.' },
          prompt: { type: 'string', description: 'Detailed task instructions to send when dispatching an Agent.' },
          column: { type: 'string', enum: ['backlog', 'doing', 'review', 'done'] },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          tags: { type: 'array', items: { type: 'string' } },
          model: { type: 'string', description: 'Optional preferred model tier (flash, pro, flash_lite).' },
          conversation_id: { type: 'string', description: 'Optional linked Antigravity conversation UUID.' },
        },
      },
    },
    {
      name: 'app_get_board',
      title: 'Get Kanban Board (App)',
      description: 'App-only tool to fetch live Kanban board state with session telemetry.',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_upsert_card',
      title: 'Upsert Kanban Card (App)',
      description: 'App-only tool to create, edit, move, or link a session on a card.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          prompt: { type: 'string' },
          column: { type: 'string', enum: ['backlog', 'doing', 'review', 'done'] },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          tags: { type: 'array', items: { type: 'string' } },
          model: { type: 'string' },
          conversationId: { type: ['string', 'null'] },
          dispatchedAt: { type: ['string', 'null'] },
        },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_card',
      title: 'Delete Kanban Card (App)',
      description: 'App-only tool to remove a card from the board.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_dispatch_card',
      title: 'Dispatch Card via ConversationService (App)',
      description: 'App-only fallback tool to launch a new background conversation via ConversationService.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'open_agent_kanban' || name === 'app_get_board') {
    const board = await getEnrichedBoard(dataDir);
    return {
      content: [{ type: 'text', text: buildBoardSummary(board) }],
      structuredContent: board,
    };
  }

  if (name === 'kanban_upsert_card' || name === 'app_upsert_card') {
    const card = upsertCard(dataDir, {
      id: args.id,
      title: args.title,
      prompt: args.prompt,
      column: args.column,
      priority: args.priority,
      tags: args.tags,
      model: args.model,
      conversationId: args.conversationId !== undefined ? args.conversationId : args.conversation_id,
      dispatchedAt: args.dispatchedAt,
    });
    const board = await getEnrichedBoard(dataDir);
    return {
      content: [{ type: 'text', text: `Saved card "${card.title}" (id=${card.id}, column=${card.column}).` }],
      structuredContent: board,
    };
  }

  if (name === 'app_delete_card') {
    deleteCard(dataDir, String(args.id || ''));
    const board = await getEnrichedBoard(dataDir);
    return {
      content: [{ type: 'text', text: `Deleted card ${args.id}.` }],
      structuredContent: board,
    };
  }

  if (name === 'app_dispatch_card') {
    const dispatchRes = await dispatchCardViaService(dataDir, String(args.id || ''));
    const board = await getEnrichedBoard(dataDir);
    return {
      isError: !dispatchRes.ok,
      content: [{ type: 'text', text: dispatchRes.ok ? `Dispatched session ${dispatchRes.conversationId}` : dispatchRes.error }],
      structuredContent: { ...board, dispatchResult: dispatchRes },
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
setTimeout(() => { try { readAppHtml(); getEnrichedBoard(dataDir).catch(() => {}); } catch {} }, 80);
