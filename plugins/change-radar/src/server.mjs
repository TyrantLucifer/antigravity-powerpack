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
  addSavedRepo,
  analyzeChanges,
  buildReviewPacket,
  getFileDiff,
} from './analyzer.mjs';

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
const APP_URI = 'ui://change-radar/app.html';
const APP_HTML_PATH = process.env.CHANGE_RADAR_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function buildTextSummary(data) {
  const s = data.summary;
  const topMods = (data.modules || [])
    .slice(0, 5)
    .map((m) => `${m.label} (${m.fileCount} files, +${m.additions}/-${m.deletions})`)
    .join(', ');
  return [
    `Change Radar: ${data.repoName}${data.branch ? ` [${data.branch}]` : ''} | scope=${data.scope}`,
    `Changes: ${s.totalFiles} files across ${s.totalModules} modules (+${s.totalAdditions} / -${s.totalDeletions}) | AI-edited: ${s.aiFilesCount} | High Risk: ${s.highRiskCount}`,
    topMods ? `Hotspot Modules: ${topMods}` : 'No changes in this scope.',
  ].join('\n');
}

const server = new Server(
  { name: 'change-radar', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Change Radar',
      description: 'Interactive Git diff heatmap, module impact graph, and code review panel.',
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
      name: 'open_change_radar',
      title: 'Change Radar',
      description:
        'Open the interactive Change Radar panel showing Git diff heatmap, module dependency impact graph, AI-edited file attribution, inline diffs, and targeted code review dispatch.',
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: {
            type: 'string',
            description: 'Optional Git repository path to inspect. Omit to auto-detect from active workspace or recent sessions.',
          },
          scope: {
            type: 'string',
            enum: ['working', 'staged', 'last_commit', 'branch', 'session'],
            description: 'Diff scope: working (uncommitted), staged, last_commit, branch (vs main/master), or session (AI-edited files).',
          },
        },
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Change Radar' },
            { type: 'global', title: 'Change Radar' },
          ],
        },
      },
    },
    {
      name: 'app_analyze_changes',
      title: 'Analyze Changes (App)',
      description: 'App-only tool to analyze a Git repository and return heatmap, impact graph, and risk-scored files.',
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string' },
          scope: { type: 'string', enum: ['working', 'staged', 'last_commit', 'branch', 'session'] },
        },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_get_file_diff',
      title: 'Get File Diff (App)',
      description: 'App-only tool to load syntax-highlighted unified diff for a specific changed file.',
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string' },
          rel_path: { type: 'string' },
          scope: { type: 'string' },
        },
        required: ['rel_path'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_build_review_packet',
      title: 'Build Review Packet (App)',
      description: 'App-only tool to package selected files and their diffs into a clean Markdown review context.',
      inputSchema: {
        type: 'object',
        properties: {
          repo_path: { type: 'string' },
          rel_paths: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string' },
          instruction: { type: 'string' },
        },
        required: ['rel_paths'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'app_add_repo',
      title: 'Add Custom Repo (App)',
      description: 'App-only tool to register a custom Git repository path.',
      inputSchema: {
        type: 'object',
        properties: { repo_path: { type: 'string' } },
        required: ['repo_path'],
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'open_change_radar' || name === 'app_analyze_changes') {
    const data = analyzeChanges(dataDir, {
      repoPath: args.repo_path,
      scope: args.scope,
    });
    return {
      content: [{ type: 'text', text: buildTextSummary(data) }],
      structuredContent: data,
    };
  }

  if (name === 'app_get_file_diff') {
    const data = getFileDiff(String(args.repo_path || ''), String(args.rel_path || ''), String(args.scope || 'working'));
    return {
      content: [{ type: 'text', text: data.ok ? data.diff : data.error }],
      structuredContent: data,
    };
  }

  if (name === 'app_build_review_packet') {
    const data = buildReviewPacket(
      String(args.repo_path || ''),
      args.rel_paths || [],
      String(args.scope || 'working'),
      String(args.instruction || '')
    );
    return {
      content: [{ type: 'text', text: data.markdown }],
      structuredContent: data,
    };
  }

  if (name === 'app_add_repo') {
    const added = addSavedRepo(dataDir, String(args.repo_path || ''));
    if (!added.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: added.error }],
        structuredContent: added,
      };
    }
    const data = analyzeChanges(dataDir, { repoPath: added.repoRoot, scope: 'working' });
    return {
      content: [{ type: 'text', text: buildTextSummary(data) }],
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
setTimeout(() => { try { readAppHtml(); analyzeChanges(dataDir, {}); } catch {} }, 120);
