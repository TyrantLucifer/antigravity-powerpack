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
import { getPetSnapshot, loadProfile, saveProfile } from './pet.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

let dataDir = path.join(PLUGIN_ROOT, '.data');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--data-dir' && process.argv[i + 1]) dataDir = process.argv[++i];
  else if (process.argv[i].startsWith('--data-dir=')) dataDir = process.argv[i].slice('--data-dir='.length);
}

const APP_URI = 'ui://agent-pet/app.html';
const APP_HTML_PATH = process.env.AGENT_PET_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

const server = new Server(
  { name: 'agent-pet', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Agent Pet',
      description: 'Pixel-art cyber coding companion powered by real Antigravity telemetry.',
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
      name: 'open_agent_pet',
      title: 'Agent Pet',
      description: 'Open your pixel-art Agent Pet companion in the side pane with live coding status, RPG evolution, achievements, and Pomodoro timer.',
      inputSchema: { type: 'object', properties: {} },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Agent Pet' },
            { type: 'global', title: 'Agent Pet' },
          ],
        },
      },
    },
    {
      name: 'app_get_pet',
      title: 'Get Pet Snapshot (App)',
      description: 'App-only fast telemetry snapshot (<2ms cached).',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_interact_pet',
      title: 'Interact with Pet (App)',
      description: 'App-only tool to feed, pat, rename, switch species/theme, or complete a Pomodoro.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['feed', 'pat', 'pomodoro_done', 'config'] },
          name: { type: 'string' },
          species: { type: 'string', enum: ['neko', 'bot', 'fox'] },
          theme: { type: 'string', enum: ['cyber', 'forest', 'midnight'] },
        },
        required: ['action'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  if (name === 'open_agent_pet' || name === 'app_get_pet') {
    const snap = getPetSnapshot(dataDir);
    return {
      content: [
        {
          type: 'text',
          text: `Agent Pet "${snap.profile.name}" Lv.${snap.rpg.level} (${snap.rpg.stage.title}) · Mood ${snap.rpg.moodScore}% · Streak ${snap.telemetry.streak}d (${snap.scanMs}ms)`,
        },
      ],
      structuredContent: snap,
    };
  }

  if (name === 'app_interact_pet') {
    const cur = loadProfile(dataDir);
    if (args.action === 'feed') {
      saveProfile(dataDir, { snacksFed: cur.snacksFed + 1, bonusXp: cur.bonusXp + 15, lastFedAt: new Date().toISOString() });
    } else if (args.action === 'pat') {
      saveProfile(dataDir, { patsCount: cur.patsCount + 1, bonusXp: cur.bonusXp + 5 });
    } else if (args.action === 'pomodoro_done') {
      saveProfile(dataDir, { pomodorosDone: cur.pomodorosDone + 1, bonusXp: cur.bonusXp + 80 });
    } else if (args.action === 'config') {
      const patch = {};
      if (typeof args.name === 'string' && args.name.trim()) patch.name = args.name.trim().slice(0, 18);
      if (['neko', 'bot', 'fox'].includes(args.species)) patch.species = args.species;
      if (['cyber', 'forest', 'midnight'].includes(args.theme)) patch.theme = args.theme;
      saveProfile(dataDir, patch);
    }
    const snap = getPetSnapshot(dataDir);
    return { content: [{ type: 'text', text: 'Updated pet.' }], structuredContent: snap };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
});

await server.connect(new StdioServerTransport());
