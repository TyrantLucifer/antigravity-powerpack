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
import { getAnalyticsReport } from './aggregator.mjs';
import { savePricing } from './pricing.mjs';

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
const APP_URI = 'ui://token-analytics/app.html';
const APP_HTML_PATH = process.env.TOKEN_ANALYTICS_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');

function fmtTok(n) {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtMoney(usd, pricing) {
  if (pricing.currency === 'CNY') {
    return `¥${(usd * pricing.usdToCny).toFixed(2)}`;
  }
  return `$${usd.toFixed(2)}`;
}

function buildTextSummary(report) {
  const s = report.summary;
  const p = report.pricing;
  const q = report.quickPeriods;
  return [
    `Token Analytics (${report.scopeLabel} · ${report.granularity})`,
    `Total: ${fmtTok(s.totalTokens)} tokens (${s.sessions} sessions, ${s.turns} turns) | Est. Cost: ${fmtMoney(s.totalCostUsd, p)} (Cache Saved: ${fmtMoney(s.cacheSavingsUsd, p)})`,
    `Today: ${fmtTok(q.today.totalTokens)} (${q.today.sessions} sessions, ${fmtMoney(q.today.totalCostUsd, p)}) | This Week: ${fmtTok(q.week.totalTokens)} (${fmtMoney(q.week.totalCostUsd, p)}) | This Month: ${fmtTok(q.month.totalTokens)} (${fmtMoney(q.month.totalCostUsd, p)})`,
    `Performance: Output Speed ${s.weightedSpeedTps ?? 'N/A'} tok/s | P50 Latency ${s.p50LatencySec ?? 'N/A'}s | Est. TTFT ${s.estTtftSec ?? 'N/A'}s`,
  ].join('\n');
}

const server = new Server(
  {
    name: 'token-analytics',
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
        name: 'Token Analytics Dashboard',
        description: 'Interactive token usage, heatmap, latency, speed, and cost dashboard.',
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
        name: 'open_token_analytics',
        title: 'Token Analytics',
        description:
          'Open or refresh the interactive Token Analytics dashboard showing daily/weekly/monthly/yearly token usage, calendar heatmap, session counts, latency, output speed, and estimated spend.',
        inputSchema: {
          type: 'object',
          properties: {
            granularity: {
              type: 'string',
              enum: ['day', 'week', 'month', 'year'],
              description: 'Optional aggregation granularity: day, week, month, or year (defaults to day).',
            },
            bucket: {
              type: 'string',
              description: 'Optional specific period key (e.g. 2026-11-26, 2026-W48, 2026-11, 2026) to inspect.',
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: APP_URI,
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'Token Analytics' },
              { type: 'global', title: 'Token Analytics' },
            ],
          },
        },
      },
      {
        name: 'app_get_analytics',
        title: 'Get Token Analytics (App)',
        description: 'App-only tool to query aggregated token usage, heatmap, latency, speed, and cost.',
        inputSchema: {
          type: 'object',
          properties: {
            granularity: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
            bucket: { type: 'string' },
            heatmap_year: { type: 'number' },
          },
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'app_save_pricing',
        title: 'Save Pricing Config (App)',
        description: 'App-only tool to save currency, USD/CNY rate, and per-model token pricing.',
        inputSchema: {
          type: 'object',
          properties: {
            currency: { type: 'string', enum: ['USD', 'CNY'] },
            usdToCny: { type: 'number' },
            models: { type: 'object' },
          },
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

  if (name === 'open_token_analytics' || name === 'app_get_analytics') {
    const report = getAnalyticsReport(dataDir, {
      granularity: args.granularity,
      bucket: args.bucket,
      heatmapYear: args.heatmap_year,
    });
    return {
      content: [{ type: 'text', text: buildTextSummary(report) }],
      structuredContent: report,
    };
  }

  if (name === 'app_save_pricing') {
    const updated = savePricing(dataDir, {
      currency: args.currency,
      usdToCny: args.usdToCny,
      models: args.models,
    });
    const report = getAnalyticsReport(dataDir, {
      granularity: args.granularity,
      bucket: args.bucket,
    });
    return {
      content: [{ type: 'text', text: `Saved pricing settings (${updated.currency}, FX=${updated.usdToCny}).` }],
      structuredContent: report,
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
setTimeout(() => { try { readAppHtml(); getAnalyticsReport(dataDir, {}); } catch {} }, 100);
