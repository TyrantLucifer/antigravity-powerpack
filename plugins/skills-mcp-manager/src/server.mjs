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
  deleteGlobalMcp,
  deleteGlobalSkill,
  deleteImportedMemory,
  importExternalMcp,
  importExternalMemory,
  importExternalSkill,
  readFilePreview,
  refreshMcpServer,
  scanInventory,
  toggleGlobalMcp,
  toggleGlobalSkill,
} from './scanner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

const APP_URI = 'ui://skills-mcp-manager/app.html';
const APP_HTML_PATH = process.env.SKILLS_MCP_MANAGER_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function buildTextSummary(data) {
  const s = data.summary;
  const lines = [
    `Skills & MCP Manager Inventory:`,
    `- Skills: ${s.activeSkills} active / ${s.totalSkills} total (global: ${s.globalSkills} [${s.disabledGlobalSkills} disabled], plugin: ${s.pluginSkills}, built-in: ${s.builtinSkills}; ~${s.estimatedSkillHeaderTokens} header tokens)`,
    `- MCP Servers: ${s.readyMcps} ready / ${s.totalMcps} total (${s.totalMcpTools} live tools)`,
    `- Plugins: ${s.totalPlugins}, Rules: ${s.totalRules}`,
    `- Available to import from Codex/Claude/Cursor: ${s.importableSkills} skills, ${s.importableMcps} MCPs, ${s.importableMemories} rule/memory packs`,
  ];
  return lines.join('\n');
}

const server = new Server(
  { name: 'skills-mcp-manager', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Skills & MCP Manager',
      description: 'Visual manager for Antigravity Skills, MCP Servers, Plugins, Rules, and Codex/Claude selective migration.',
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
      name: 'open_skills_mcp_manager',
      title: 'Skills & MCP Manager',
      description:
        'Open the interactive Skills & MCP Manager dashboard to inspect all installed Antigravity Skills, MCP servers, Plugins, and Rules, toggle global items, and selectively import from Codex/Claude/Cursor.',
      inputSchema: {
        type: 'object',
        properties: {
          tab: {
            type: 'string',
            enum: ['skills', 'mcps', 'plugins', 'migrate'],
            description: 'Initial tab to display (default: skills).',
          },
          query: { type: 'string', description: 'Optional filter keyword.' },
        },
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Skills & MCP Manager' },
            { type: 'global', title: 'Skills & MCP Manager' },
          ],
        },
      },
    },
    {
      name: 'app_get_inventory',
      title: 'Get Inventory (App)',
      description: 'App-only tool to scan all installed Antigravity Skills, MCPs, Plugins, Rules, and external Codex/Claude assets.',
      inputSchema: { type: 'object', properties: {} },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_read_preview',
      title: 'Read File Preview (App)',
      description: 'App-only tool to safely preview a SKILL.md or Rule/Memory Markdown file.',
      inputSchema: {
        type: 'object',
        properties: { file_path: { type: 'string' } },
        required: ['file_path'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_toggle_skill',
      title: 'Toggle Global Skill (App)',
      description: 'App-only tool to enable or disable a global Antigravity skill.',
      inputSchema: {
        type: 'object',
        properties: {
          dir_name: { type: 'string' },
          enable: { type: 'boolean' },
        },
        required: ['dir_name', 'enable'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_skill',
      title: 'Delete Global Skill (App)',
      description: 'App-only tool to delete a global Antigravity skill.',
      inputSchema: {
        type: 'object',
        properties: { dir_name: { type: 'string' } },
        required: ['dir_name'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_import_skill',
      title: 'Import External Skill (App)',
      description: 'App-only tool to selectively import a single skill from Codex or Claude.',
      inputSchema: {
        type: 'object',
        properties: {
          dir_name: { type: 'string' },
          source: { type: 'string' },
        },
        required: ['dir_name'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_toggle_mcp',
      title: 'Toggle Global MCP (App)',
      description: 'App-only tool to enable or disable an entry in global mcp_config.json.',
      inputSchema: {
        type: 'object',
        properties: {
          server_name: { type: 'string' },
          enable: { type: 'boolean' },
        },
        required: ['server_name', 'enable'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_mcp',
      title: 'Delete Global MCP (App)',
      description: 'App-only tool to remove an entry from global mcp_config.json.',
      inputSchema: {
        type: 'object',
        properties: { server_name: { type: 'string' } },
        required: ['server_name'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_import_mcp',
      title: 'Import External MCP (App)',
      description: 'App-only tool to selectively import a single MCP server from Codex, Claude, Cursor, or Gemini CLI.',
      inputSchema: {
        type: 'object',
        properties: {
          server_name: { type: 'string' },
          source: { type: 'string' },
        },
        required: ['server_name', 'source'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_refresh_mcp',
      title: 'Refresh MCP Server (App)',
      description: 'App-only tool to live-reload an MCP server.',
      inputSchema: {
        type: 'object',
        properties: { server_name: { type: 'string' } },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_import_memory',
      title: 'Import External Memory/Rule (App)',
      description: 'App-only tool to import Codex AGENTS.md or Claude project memories into migrated-memories plugin.',
      inputSchema: {
        type: 'object',
        properties: { memory_id: { type: 'string' } },
        required: ['memory_id'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_delete_memory',
      title: 'Delete Imported Memory Rule (App)',
      description: 'App-only tool to remove an imported memory rule file from migrated-memories plugin.',
      inputSchema: {
        type: 'object',
        properties: { file_path: { type: 'string' } },
        required: ['file_path'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    if (name === 'open_skills_mcp_manager') {
      const inv = await scanInventory();
      const payload = { ...inv, initialTab: args.tab || 'skills', initialQuery: args.query || '' };
      return {
        content: [{ type: 'text', text: buildTextSummary(inv) }],
        structuredContent: payload,
      };
    }

    if (name === 'app_get_inventory') {
      const inv = await scanInventory(true);
      return { content: [{ type: 'text', text: buildTextSummary(inv) }], structuredContent: inv };
    }

    if (name === 'app_read_preview') {
      const res = readFilePreview(args.file_path);
      return { content: [{ type: 'text', text: res.ok ? res.name : res.error }], structuredContent: res };
    }

    if (name === 'app_toggle_skill') {
      const res = toggleGlobalSkill(args.dir_name, Boolean(args.enable));
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_delete_skill') {
      const res = deleteGlobalSkill(args.dir_name);
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_import_skill') {
      const res = importExternalSkill(args.dir_name, args.source || 'codex');
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_toggle_mcp') {
      const res = await toggleGlobalMcp(args.server_name, Boolean(args.enable));
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_delete_mcp') {
      const res = await deleteGlobalMcp(args.server_name);
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_import_mcp') {
      const res = await importExternalMcp(args.server_name, args.source || 'codex');
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_refresh_mcp') {
      const res = await refreshMcpServer(args.server_name || '');
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? `Refreshed ${res.serverName}` : 'Refresh failed' }],
        structuredContent: { action: { ok: res.ok, message: res.ok ? `已触发 ${res.serverName} 热重载` : '热重载失败' }, inventory: inv },
      };
    }

    if (name === 'app_import_memory') {
      const res = importExternalMemory(args.memory_id);
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    if (name === 'app_delete_memory') {
      const res = deleteImportedMemory(args.file_path);
      const inv = await scanInventory(true);
      return {
        content: [{ type: 'text', text: res.ok ? res.message : res.error }],
        structuredContent: { action: res, inventory: inv },
      };
    }

    return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error: ${err?.message || err}` }],
      structuredContent: { ok: false, error: String(err?.message || err) },
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
setTimeout(() => { try { readAppHtml(); scanInventory().catch(() => {}); } catch {} }, 80);
