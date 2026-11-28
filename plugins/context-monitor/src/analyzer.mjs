import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export const DEFAULT_MODEL_LIMITS = {
  'gemini-4-neon-high': 1_000_000,
  'gemini-4-neon': 1_000_000,
  'gemini-4-carbon-high': 1_000_000,
  'gemini-4-hydrogen-tiered-high': 1_000_000,
  'gemini-4-pro': 1_000_000,
  'gemini-4-flash': 1_000_000,
  'gemini-3-pro': 1_000_000,
  'gemini-3-flash': 1_000_000,
  'gemini-2.5-pro': 1_000_000,
  'gemini-2.5-flash': 1_000_000,
  'claude-opus-5-5-high': 200_000,
  'claude-sonnet-4': 200_000,
  'claude-opus-4': 200_000,
  'claude-3-7-sonnet': 200_000,
  'gpt-5': 400_000,
  'gpt-4o': 128_000,
  default: 1_000_000,
};

export const DEFAULT_ACCOUNT_BUDGETS = {
  h5: 50_000_000,
  today: 150_000_000,
  week: 800_000_000,
  month: 3_000_000_000,
};

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

const TOOL_PALETTE = [
  '#0ea5e9', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899',
  '#14b8a6', '#f97316', '#6366f1', '#06b6d4', '#84cc16',
];

// Multi-tier incremental caches for <2ms warm latency
const jsonlStepsCache = new Map(); // filePath -> { mtimeMs, size, steps }
const quickSummaryCache = new Map(); // filePath -> { mtimeMs, size, raw }
const sessionAnalysisCache = new Map(); // filePath -> { mtimeMs, size, limitsSig, result }
const accountFileCache = new Map(); // filePath -> { mtimeMs, size, records }
let titleCache = { map: new Map(), fetchedAt: 0, inflight: null };
let staticHintsCache = { value: null, fetchedAt: 0 };

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localDayKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localMonthKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function localWeekKey(d) {
  const tmp = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayNum = (tmp.getDay() + 6) % 7;
  tmp.setDate(tmp.getDate() - dayNum + 3);
  const isoYear = tmp.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Day = (jan4.getDay() + 6) % 7;
  const firstThursday = new Date(isoYear, 0, 4 - jan4Day + 3);
  const weekNo = 1 + Math.round((tmp - firstThursday) / 604800000);
  return `${isoYear}-W${pad2(weekNo)}`;
}

function estimateCostUsd(model, inp, cache, out) {
  const low = (model || '').toLowerCase();
  let r = { i: 2.0, c: 0.2, o: 12.0 };
  if (low.includes('flash') || low.includes('lite') || low.includes('hydrogen')) r = { i: 0.5, c: 0.05, o: 3.0 };
  else if (low.includes('carbon')) r = { i: 2.5, c: 0.25, o: 15.0 };
  else if (low.includes('opus')) r = { i: 5.0, c: 0.5, o: 25.0 };
  else if (low.includes('sonnet')) r = { i: 3.0, c: 0.3, o: 15.0 };
  const total = (inp / 1e6) * r.i + (cache / 1e6) * r.c + (out / 1e6) * r.o;
  const noCache = ((inp + cache) / 1e6) * r.i + (out / 1e6) * r.o;
  return { totalUsd: total, savedUsd: Math.max(0, noCache - total) };
}

export function loadSettings(dataDir) {
  const file = path.join(dataDir, 'settings.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      modelLimits: { ...DEFAULT_MODEL_LIMITS, ...(parsed.modelLimits || {}) },
      accountBudgets: { ...DEFAULT_ACCOUNT_BUDGETS, ...(parsed.accountBudgets || {}) },
    };
  } catch {
    return {
      modelLimits: { ...DEFAULT_MODEL_LIMITS },
      accountBudgets: { ...DEFAULT_ACCOUNT_BUDGETS },
    };
  }
}

export function saveSettings(dataDir, patch) {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadSettings(dataDir);
  const next = {
    modelLimits: { ...current.modelLimits, ...(patch.modelLimits || {}) },
    accountBudgets: { ...current.accountBudgets, ...(patch.accountBudgets || {}) },
  };
  const file = path.join(dataDir, 'settings.json');
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

export function readActiveSession(dataDir) {
  const file = path.join(dataDir, 'active_session.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveModelMaxTokens(modelName, modelLimits) {
  if (!modelName) return modelLimits.default || 1_000_000;
  if (modelLimits[modelName]) return modelLimits[modelName];
  const lower = modelName.toLowerCase();
  for (const [key, limit] of Object.entries(modelLimits)) {
    if (key !== 'default' && lower.includes(key.toLowerCase())) return limit;
  }
  if (lower.includes('claude')) return 200_000;
  if (lower.includes('gemini')) return 1_000_000;
  return modelLimits.default || 1_000_000;
}

export function estimateTokens(text, mediaCount = 0) {
  let tokens = mediaCount * 258;
  if (!text) return tokens;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x3400 && code <= 0x4dbf)
    ) {
      cjk++;
    }
  }
  const nonCjk = text.length - cjk;
  tokens += Math.ceil(cjk * 0.72 + nonCjk * 0.27);
  return Math.max(1, tokens);
}

function cleanUserPromptSnippet(content) {
  if (!content) return '';
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const body = match ? match[1] : content;
  return body.replace(/\s+/g, ' ').trim().slice(0, 140);
}

function stripJsonQuotes(val) {
  if (typeof val !== 'string') return String(val ?? '');
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    try { return JSON.parse(val); } catch { return val.slice(1, -1); }
  }
  return val;
}

function describeToolCall(tc) {
  if (!tc || !tc.name) return 'unknown_tool';
  const args = tc.args || {};
  const pathArg = args.Path || args.path || args.FilePath || args.file_path || args.TargetFile;
  if (pathArg) {
    const clean = stripJsonQuotes(pathArg);
    const parts = clean.split('/').filter(Boolean);
    const shortPath = parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : clean;
    return `${tc.name} (${shortPath})`;
  }
  const cmdArg = args.CommandLine || args.command || args.query;
  if (cmdArg) {
    const clean = stripJsonQuotes(cmdArg).replace(/\s+/g, ' ').trim();
    return `${tc.name}: ${clean.slice(0, 52)}${clean.length > 52 ? '…' : ''}`;
  }
  return tc.name;
}

function findTranscriptFiles(conversationId, activeHint = null) {
  const candidates = [];
  if (activeHint && activeHint.conversationId === conversationId && activeHint.transcriptPath) {
    const dir = path.dirname(activeHint.transcriptPath);
    candidates.push(path.join(dir, 'transcript_full.jsonl'));
    candidates.push(activeHint.transcriptPath);
  }
  for (const brainRoot of BRAIN_DIRS) {
    const logDir = path.join(brainRoot, conversationId, '.system_generated', 'logs');
    candidates.push(path.join(logDir, 'transcript_full.jsonl'));
    candidates.push(path.join(logDir, 'transcript.jsonl'));
  }
  const seen = new Set();
  for (const p of candidates) {
    if (seen.has(p)) continue;
    seen.add(p);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function parseJsonlFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const cached = jsonlStepsCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { steps: cached.steps, stat };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n');
    const steps = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try { steps.push(JSON.parse(trimmed)); } catch {}
    }
    if (jsonlStepsCache.size > 10) {
      jsonlStepsCache.delete(jsonlStepsCache.keys().next().value);
    }
    jsonlStepsCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, steps });
    return { steps, stat };
  } catch {
    return { steps: [], stat: null };
  }
}

async function fetchConversationTitles() {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return titleCache.map;

  const now = Date.now();
  if (now - titleCache.fetchedAt < 45_000 && titleCache.fetchedAt > 0) return titleCache.map;

  // Non-blocking stale-while-revalidate: never stall cold-start or UI refresh on RPC latency!
  if (!titleCache.inflight) {
    titleCache.fetchedAt = now; // Backoff even on failure so unreachable LS never stalls
    titleCache.inflight = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/ListConversations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrf,
          },
          body: JSON.stringify({ pageSize: 50, includeArchived: false }),
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = await res.json();
        const map = new Map();
        for (const c of data.conversations || []) {
          map.set(c.id, {
            title: c.annotations?.title || c.state?.summary || '',
            runState: c.state?.runState || '',
            updateTime: c.state?.updateTime || '',
          });
        }
        titleCache.map = map;
        titleCache.fetchedAt = Date.now();
      } catch {
        // Keep fallback titles silently
      } finally {
        clearTimeout(timer);
        titleCache.inflight = null;
      }
    })();
  }
  return titleCache.map;
}

function discoverAllTranscripts() {
  const discovered = new Map();
  for (const brainRoot of BRAIN_DIRS) {
    if (!fs.existsSync(brainRoot)) continue;
    let entries = [];
    try { entries = fs.readdirSync(brainRoot, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const id = ent.name;
      const logDir = path.join(brainRoot, id, '.system_generated', 'logs');
      const compactPath = path.join(logDir, 'transcript.jsonl');
      const fullPath = path.join(logDir, 'transcript_full.jsonl');
      const target = fs.existsSync(compactPath) ? compactPath : fs.existsSync(fullPath) ? fullPath : null;
      if (!target) continue;
      try {
        const stat = fs.statSync(target);
        const existing = discovered.get(id);
        if (!existing || stat.mtimeMs > existing.mtimeMs) {
          discovered.set(id, {
            id,
            compactPath: fs.existsSync(compactPath) ? compactPath : target,
            fullPath: fs.existsSync(fullPath) ? fullPath : target,
            mtimeMs: stat.mtimeMs,
          });
        }
      } catch {}
    }
  }
  return [...discovered.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function quickSessionSummary(readPath, id, mtimeMs, modelLimits, titleInfo, activeId) {
  let statsObj;
  try {
    const stat = fs.statSync(readPath);
    const cached = quickSummaryCache.get(readPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      statsObj = cached.raw;
    } else {
      let firstUserText = '';
      let model = '';
      let lastInput = 0;
      let lastCache = 0;
      let lastOutput = 0;
      let turnCount = 0;
      let compactionCount = 0;
      let stepCount = 0;

      const lines = fs.readFileSync(readPath, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let obj;
        try { obj = JSON.parse(trimmed); } catch { continue; }
        stepCount++;
        if (!firstUserText && obj.type === 'USER_INPUT' && obj.content) {
          firstUserText = cleanUserPromptSnippet(obj.content);
        } else if (obj.type === 'PLANNER_RESPONSE') {
          turnCount++;
          if (obj.model) model = obj.model;
          if (typeof obj.input_tokens === 'number' || typeof obj.cache_read_tokens === 'number') {
            lastInput = obj.input_tokens || 0;
            lastCache = obj.cache_read_tokens || 0;
            lastOutput = obj.output_tokens || 0;
          }
        } else if (obj.type === 'CHECKPOINT') {
          compactionCount++;
        }
      }
      statsObj = { firstUserText, model, lastInput, lastCache, lastOutput, turnCount, compactionCount, stepCount };
      quickSummaryCache.set(readPath, { mtimeMs: stat.mtimeMs, size: stat.size, raw: statsObj });
    }
  } catch {
    return null;
  }

  const { firstUserText, model, lastInput, lastCache, lastOutput, turnCount, compactionCount, stepCount } = statsObj;
  const currentContextTokens = lastInput + lastCache;
  const maxContextTokens = resolveModelMaxTokens(model, modelLimits);
  const usagePct = maxContextTokens > 0 ? Number(((currentContextTokens / maxContextTokens) * 100).toFixed(2)) : 0;
  const cacheHitRate = currentContextTokens > 0 ? Number(((lastCache / currentContextTokens) * 100).toFixed(1)) : 0;

  return {
    id,
    title: (titleInfo && titleInfo.title) || firstUserText || `Session ${id.slice(0, 8)}`,
    runState: (titleInfo && titleInfo.runState) || '',
    updatedAt: (titleInfo && titleInfo.updateTime) || new Date(mtimeMs).toISOString(),
    mtimeMs,
    model: model || 'unknown',
    currentContextTokens,
    maxContextTokens,
    usagePct,
    cacheHitRate,
    lastOutputTokens: lastOutput,
    turnCount,
    compactionCount,
    stepCount,
    isActive: id === activeId,
  };
}

/**
 * High-speed account-wide local token usage rollup across all sessions (< 2ms warm cached).
 * Pre-aggregates per-file stats by (dayKey, weekKey, monthKey, model) so warm ticks do O(files) work instead of O(turns)!
 */
function parseAccountFileSummary(filePath, sessionId) {
  const stat = fs.statSync(filePath);
  const cached = accountFileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.summary;
  }

  const byDayModel = new Map(); // "YYYY-MM-DD|week|month|model" -> agg
  const recentRecords = []; // only turns within last 12h need ms-level 5h rolling filter
  const h12Cutoff = Date.now() - 12 * 3600_000;

  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  for (const line of lines) {
    if (!line.includes('PLANNER_RESPONSE') && !line.includes('CHECKPOINT')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type !== 'PLANNER_RESPONSE' && obj.type !== 'CHECKPOINT') continue;
    const inp = obj.input_tokens || 0;
    const cache = obj.cache_read_tokens || 0;
    const out = obj.output_tokens || 0;
    if (inp === 0 && cache === 0 && out === 0) continue;
    const tsMs = obj.created_at ? Date.parse(obj.created_at) : stat.mtimeMs;
    if (Number.isNaN(tsMs)) continue;
    const model = obj.model || (obj.type === 'CHECKPOINT' ? 'checkpoint' : 'unknown');
    const toolCalls = Array.isArray(obj.tool_calls) ? obj.tool_calls.length : 0;

    const d = new Date(tsMs);
    const dk = localDayKey(d);
    const wk = localWeekKey(d);
    const mk = localMonthKey(d);
    const key = `${dk}|${wk}|${mk}|${model}`;
    let agg = byDayModel.get(key);
    if (!agg) {
      agg = { sessionId, dk, wk, mk, model, inp: 0, cache: 0, out: 0, turns: 0, toolCalls: 0, costUsd: 0, savedUsd: 0 };
      byDayModel.set(key, agg);
    }
    const c = estimateCostUsd(model, inp, cache, out);
    agg.inp += inp;
    agg.cache += cache;
    agg.out += out;
    agg.turns++;
    agg.toolCalls += toolCalls;
    agg.costUsd += c.totalUsd;
    agg.savedUsd += c.savedUsd;

    if (tsMs >= h12Cutoff) {
      recentRecords.push({ sessionId, tsMs, model, inp, cache, out, toolCalls, costUsd: c.totalUsd, savedUsd: c.savedUsd });
    }
  }

  const summary = { groups: [...byDayModel.values()], recentRecords };
  accountFileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
  return summary;
}

function emptyBucket(budgetTokens) {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    turns: 0,
    toolCalls: 0,
    sessions: new Set(),
    costUsd: 0,
    savedUsd: 0,
    budgetTokens,
    byModel: new Map(),
  };
}

function addAggToBucket(b, g) {
  const tot = g.inp + g.cache + g.out;
  b.totalTokens += tot;
  b.inputTokens += g.inp;
  b.cacheReadTokens += g.cache;
  b.outputTokens += g.out;
  b.turns += g.turns || 1;
  b.toolCalls += g.toolCalls || 0;
  b.sessions.add(g.sessionId);
  b.costUsd += g.costUsd;
  b.savedUsd += g.savedUsd;

  let m = b.byModel.get(g.model);
  if (!m) {
    m = { model: g.model, totalTokens: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, turns: 0, costUsd: 0 };
    b.byModel.set(g.model, m);
  }
  m.totalTokens += tot;
  m.inputTokens += g.inp;
  m.cacheReadTokens += g.cache;
  m.outputTokens += g.out;
  m.turns += g.turns || 1;
  m.costUsd += g.costUsd;
}

function finalizeBucket(b) {
  const inAll = b.inputTokens + b.cacheReadTokens;
  const cacheHitRate = inAll > 0 ? Number(((b.cacheReadTokens / inAll) * 100).toFixed(1)) : 0;
  const budgetPct = b.budgetTokens > 0 ? Number(((b.totalTokens / b.budgetTokens) * 100).toFixed(1)) : 0;
  return {
    totalTokens: b.totalTokens,
    inputTokens: b.inputTokens,
    cacheReadTokens: b.cacheReadTokens,
    outputTokens: b.outputTokens,
    turns: b.turns,
    toolCalls: b.toolCalls,
    sessions: b.sessions.size,
    cacheHitRate,
    estCostCny: Number((b.costUsd * 7.25).toFixed(2)),
    estCostUsd: Number(b.costUsd.toFixed(2)),
    cacheSavedCny: Number((b.savedUsd * 7.25).toFixed(2)),
    budgetTokens: b.budgetTokens,
    budgetPct,
    byModel: [...b.byModel.values()]
      .sort((a, b2) => b2.totalTokens - a.totalTokens)
      .slice(0, 6)
      .map((m) => ({
        ...m,
        sharePct: b.totalTokens > 0 ? Number(((m.totalTokens / b.totalTokens) * 100).toFixed(1)) : 0,
        estCostCny: Number((m.costUsd * 7.25).toFixed(2)),
      })),
  };
}

export function computeAccountUsage(discovered, accountBudgets) {
  const now = new Date();
  const nowMs = now.getTime();
  const h5Cutoff = nowMs - 5 * 3600_000;
  const todayK = localDayKey(now);
  const weekK = localWeekKey(now);
  const monthK = localMonthKey(now);

  const buckets = {
    h5: emptyBucket(accountBudgets.h5),
    today: emptyBucket(accountBudgets.today),
    week: emptyBucket(accountBudgets.week),
    month: emptyBucket(accountBudgets.month),
    all: emptyBucket(0),
  };

  for (const item of discovered) {
    try {
      const { groups, recentRecords } = parseAccountFileSummary(item.compactPath, item.id);
      for (const g of groups) {
        addAggToBucket(buckets.all, g);
        if (g.dk === todayK) addAggToBucket(buckets.today, g);
        if (g.wk === weekK) addAggToBucket(buckets.week, g);
        if (g.mk === monthK) addAggToBucket(buckets.month, g);
      }
      for (const r of recentRecords) {
        if (r.tsMs >= h5Cutoff) addAggToBucket(buckets.h5, r);
      }
    } catch {}
  }

  return {
    totalSessionsScanned: discovered.length,
    budgets: accountBudgets,
    periods: {
      h5: finalizeBucket(buckets.h5),
      today: finalizeBucket(buckets.today),
      week: finalizeBucket(buckets.week),
      month: finalizeBucket(buckets.month),
      all: finalizeBucket(buckets.all),
    },
  };
}

export async function listSessions(dataDir, limit = 25) {
  const settings = loadSettings(dataDir);
  const active = readActiveSession(dataDir);
  const titleMap = await fetchConversationTitles();
  const discovered = discoverAllTranscripts();
  const sorted = discovered.slice(0, limit);

  const activeId = active?.conversationId || sorted[0]?.id || null;
  const sessions = [];
  for (const item of sorted) {
    const summary = quickSessionSummary(
      item.compactPath,
      item.id,
      item.mtimeMs,
      settings.modelLimits,
      titleMap.get(item.id),
      activeId
    );
    if (summary) sessions.push(summary);
  }

  return {
    activeConversationId: activeId,
    activeHint: active,
    sessions,
    discovered,
    modelLimits: settings.modelLimits,
    accountBudgets: settings.accountBudgets,
  };
}

function inspectStaticConfigHints() {
  const now = Date.now();
  if (staticHintsCache.value && now - staticHintsCache.fetchedAt < 60_000) {
    return staticHintsCache.value;
  }
  const configRoot = path.join(os.homedir(), '.gemini', 'config');
  let userSkillCount = 0;
  let pluginCount = 0;
  let mcpServerCount = 0;
  const ruleFiles = [];

  try {
    const skillsDir = path.join(configRoot, 'skills');
    if (fs.existsSync(skillsDir)) {
      userSkillCount = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
    }
  } catch {}
  try {
    const pluginsDir = path.join(configRoot, 'plugins');
    if (fs.existsSync(pluginsDir)) {
      pluginCount = fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
    }
  } catch {}
  try {
    const mcpPath = path.join(configRoot, 'mcp_config.json');
    if (fs.existsSync(mcpPath)) {
      const cfg = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
      mcpServerCount = Object.keys(cfg.mcpServers || {}).length;
    }
  } catch {}
  for (const candidate of [
    path.join(os.homedir(), '.gemini', 'GEMINI.md'),
    path.join(configRoot, 'GEMINI.md'),
    path.join(configRoot, 'AGENTS.md'),
  ]) {
    try {
      if (fs.existsSync(candidate)) ruleFiles.push({ name: path.basename(candidate), bytes: fs.statSync(candidate).size });
    } catch {}
  }

  const value = { userSkillCount, pluginCount, mcpServerCount, ruleFiles };
  staticHintsCache = { value, fetchedAt: now };
  return value;
}

export async function analyzeSession(dataDir, requestedConversationId = null) {
  const t0 = performance.now();
  const listing = await listSessions(dataDir, 30);
  const settings = loadSettings(dataDir);
  const activeHint = readActiveSession(dataDir);

  let targetId = requestedConversationId || listing.activeConversationId;
  if (!targetId && listing.sessions.length > 0) targetId = listing.sessions[0].id;

  const accountUsage = computeAccountUsage(listing.discovered, settings.accountBudgets);

  if (!targetId) {
    return {
      ok: false,
      error: 'No Antigravity session transcripts found.',
      sessions: listing.sessions,
      modelLimits: settings.modelLimits,
      accountUsage,
      computeMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const filePath = findTranscriptFiles(targetId, activeHint);
  if (!filePath) {
    return {
      ok: false,
      error: `Transcript file not found for conversation ${targetId}.`,
      conversationId: targetId,
      sessions: listing.sessions,
      modelLimits: settings.modelLimits,
      accountUsage,
      computeMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const { steps, stat } = parseJsonlFile(filePath);
  const limitsSig = JSON.stringify(settings.modelLimits);
  const cachedFull = stat ? sessionAnalysisCache.get(filePath) : null;
  const sessionMeta = listing.sessions.find((s) => s.id === targetId) || null;

  if (cachedFull && cachedFull.mtimeMs === stat.mtimeMs && cachedFull.size === stat.size && cachedFull.limitsSig === limitsSig) {
    return {
      ...cachedFull.result,
      title: sessionMeta?.title || cachedFull.result.title,
      runState: sessionMeta?.runState || cachedFull.result.runState,
      updatedAt: sessionMeta?.updatedAt || cachedFull.result.updatedAt,
      sessions: listing.sessions,
      accountUsage,
      computeMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const isFullTranscript = filePath.endsWith('transcript_full.jsonl');

  // 1. Full-session telemetry, turn counters & tool distribution across ENTIRE session
  const timeline = [];
  const compactions = [];
  let model = '';
  let cumulativeOutputTokens = 0;
  let cumulativeUncachedInputTokens = 0;
  let cumulativeCacheReadTokens = 0;
  let sessionCostUsd = 0;
  let sessionSavedUsd = 0;
  let firstPlannerIdx = -1;
  let lastCheckpointIdx = -1;

  // Detailed turn & tool call metrics (full session)
  let userTurns = 0;
  let modelTurns = 0;
  let textReplyTurns = 0;
  let toolCallTurns = 0;
  let totalToolCalls = 0;
  let maxParallelTools = 0;
  let toolErrorCount = 0;
  let systemNoticeCount = 0;
  const sessionToolStats = new Map(); // toolName -> { name, calls, errors, turnsUsed }
  const fullPendingCalls = [];

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.type === 'USER_INPUT') {
      userTurns++;
    } else if (s.type === 'SYSTEM_MESSAGE') {
      systemNoticeCount++;
    } else if (s.type === 'GENERIC') {
      const matched = fullPendingCalls.length ? fullPendingCalls.shift() : null;
      const isErr = Boolean(s.error) || (typeof s.content === 'string' && /Command exited with code [1-9]/.test(s.content));
      if (isErr) {
        toolErrorCount++;
        if (matched && sessionToolStats.has(matched)) {
          sessionToolStats.get(matched).errors++;
        }
      }
    } else if (s.type === 'PLANNER_RESPONSE') {
      modelTurns++;
      if (firstPlannerIdx === -1) firstPlannerIdx = i;
      if (s.model) model = s.model;
      const inp = s.input_tokens || 0;
      const cache = s.cache_read_tokens || 0;
      const out = s.output_tokens || 0;
      const total = inp + cache;
      cumulativeOutputTokens += out;
      cumulativeUncachedInputTokens += inp;
      cumulativeCacheReadTokens += cache;

      const cost = estimateCostUsd(s.model || model, inp, cache, out);
      sessionCostUsd += cost.totalUsd;
      sessionSavedUsd += cost.savedUsd;

      if (s.content && s.content.trim()) textReplyTurns++;

      const tcList = Array.isArray(s.tool_calls) ? s.tool_calls : [];
      if (tcList.length > 0) {
        toolCallTurns++;
        totalToolCalls += tcList.length;
        if (tcList.length > maxParallelTools) maxParallelTools = tcList.length;
        const turnToolSet = new Set();
        for (const tc of tcList) {
          const tName = tc?.name || 'unknown_tool';
          fullPendingCalls.push(tName);
          turnToolSet.add(tName);
          let st = sessionToolStats.get(tName);
          if (!st) {
            st = { name: tName, calls: 0, errors: 0, turnsUsed: 0 };
            sessionToolStats.set(tName, st);
          }
          st.calls++;
        }
        for (const tName of turnToolSet) {
          sessionToolStats.get(tName).turnsUsed++;
        }
      }

      timeline.push({
        turn: timeline.length + 1,
        stepIndex: s.step_index ?? i,
        timestamp: s.created_at || '',
        model: s.model || model,
        inputTokens: inp,
        cacheReadTokens: cache,
        totalContextTokens: total,
        outputTokens: out,
        cacheHitRate: total > 0 ? Number(((cache / total) * 100).toFixed(1)) : 0,
        toolCallCount: tcList.length,
        isCompaction: false,
      });
    } else if (s.type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
      const inp = s.input_tokens || 0;
      const cache = s.cache_read_tokens || 0;
      const out = s.output_tokens || 0;
      cumulativeUncachedInputTokens += inp;
      cumulativeCacheReadTokens += cache;
      cumulativeOutputTokens += out;
      const preTotal = inp + cache;
      compactions.push({
        stepIndex: s.step_index ?? i,
        timestamp: s.created_at || '',
        preCompactionTokens: preTotal,
        summaryChars: (s.content || '').length,
      });
      timeline.push({
        turn: timeline.length + 1,
        stepIndex: s.step_index ?? i,
        timestamp: s.created_at || '',
        model: model || 'checkpoint',
        inputTokens: inp,
        cacheReadTokens: cache,
        totalContextTokens: preTotal,
        outputTokens: out,
        cacheHitRate: preTotal > 0 ? Number(((cache / preTotal) * 100).toFixed(1)) : 0,
        toolCallCount: 0,
        isCompaction: true,
      });
    }
  }

  // 2. Session baseline overhead
  let initialBaselineTokens = 0;
  if (firstPlannerIdx !== -1) {
    const firstResp = steps[firstPlannerIdx];
    const firstTotal = (firstResp.input_tokens || 0) + (firstResp.cache_read_tokens || 0);
    let preEst = 0;
    for (let i = 0; i < firstPlannerIdx; i++) {
      const s = steps[i];
      preEst += estimateTokens(s.content || '', Array.isArray(s.media) ? s.media.length : 0);
    }
    initialBaselineTokens = Math.max(0, firstTotal - preEst);
  }

  // 3. Active window breakdown
  const activeStartIdx = lastCheckpointIdx !== -1 ? lastCheckpointIdx : 0;
  const activeItems = [];
  const pendingToolCalls = [];
  const segments = [];
  let currentSegmentItems = [];

  for (let i = activeStartIdx; i < steps.length; i++) {
    const s = steps[i];
    const stepIndex = s.step_index ?? i;
    const mediaCount = Array.isArray(s.media) ? s.media.length : 0;

    if (s.type === 'CHECKPOINT') {
      const text = s.content || '';
      currentSegmentItems.push({
        stepIndex,
        category: 'compaction_summary',
        toolName: null,
        label: `Compaction Summary (step #${stepIndex})`,
        chars: text.length,
        estTokens: estimateTokens(text, 0),
        preview: text.replace(/\s+/g, ' ').trim().slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'USER_INPUT') {
      const text = s.content || '';
      const snippet = cleanUserPromptSnippet(text);
      currentSegmentItems.push({
        stepIndex,
        category: 'user_input',
        toolName: null,
        label: snippet ? `User: ${snippet.slice(0, 64)}${snippet.length > 64 ? '…' : ''}` : `User input #${stepIndex}`,
        chars: text.length,
        estTokens: estimateTokens(text, mediaCount),
        preview: snippet.slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'SYSTEM_MESSAGE') {
      const text = s.content || '';
      currentSegmentItems.push({
        stepIndex,
        category: 'system_message',
        toolName: null,
        label: `System Notice (#${stepIndex})`,
        chars: text.length,
        estTokens: estimateTokens(text, 0),
        preview: text.replace(/\s+/g, ' ').trim().slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'GENERIC') {
      const text = s.content || s.error || '';
      const matchedCall = pendingToolCalls.length > 0 ? pendingToolCalls.shift() : null;
      const toolName = matchedCall?.name || 'tool_output';
      currentSegmentItems.push({
        stepIndex,
        category: 'tool_result',
        toolName,
        label: matchedCall ? describeToolCall(matchedCall) : `Tool Output (#${stepIndex})`,
        chars: text.length,
        estTokens: estimateTokens(text, mediaCount),
        preview: text.replace(/\s+/g, ' ').trim().slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'PLANNER_RESPONSE') {
      const realTotal = (s.input_tokens || 0) + (s.cache_read_tokens || 0);
      segments.push({
        plannerStepIndex: stepIndex,
        realTotal,
        inputTokens: s.input_tokens || 0,
        cacheReadTokens: s.cache_read_tokens || 0,
        outputTokens: s.output_tokens || 0,
        items: currentSegmentItems,
      });
      currentSegmentItems = [];

      if (s.content && s.content.trim()) {
        currentSegmentItems.push({
          stepIndex,
          category: 'assistant_reply',
          toolName: null,
          label: `Assistant Reply (#${stepIndex})`,
          chars: s.content.length,
          estTokens: estimateTokens(s.content, 0),
          preview: s.content.replace(/\s+/g, ' ').trim().slice(0, 180),
          timestamp: s.created_at || '',
        });
      }
      if (Array.isArray(s.tool_calls) && s.tool_calls.length > 0) {
        for (const tc of s.tool_calls) {
          pendingToolCalls.push(tc);
          const tcJson = JSON.stringify(tc);
          currentSegmentItems.push({
            stepIndex,
            category: 'tool_call',
            toolName: tc.name || 'unknown_tool',
            label: `Call: ${describeToolCall(tc)}`,
            chars: tcJson.length,
            estTokens: estimateTokens(tcJson, 0),
            preview: tcJson.slice(0, 180),
            timestamp: s.created_at || '',
          });
        }
      }
      if (s.thinking && s.thinking.trim()) {
        currentSegmentItems.push({
          stepIndex,
          category: 'thinking',
          toolName: null,
          label: `Thinking (#${stepIndex})`,
          chars: s.thinking.length,
          estTokens: Math.max(1, Math.round(estimateTokens(s.thinking, 0) * 0.35)),
          preview: s.thinking.replace(/\s+/g, ' ').trim().slice(0, 180),
          timestamp: s.created_at || '',
        });
      }
    }
  }

  // 4. Calibrate active items against real API token deltas
  let systemBaselineTokens = initialBaselineTokens;
  let prevRealTotal = 0;

  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx];
    const sumEst = seg.items.reduce((acc, it) => acc + it.estTokens, 0);

    if (idx === 0) {
      if (lastCheckpointIdx === -1) {
        systemBaselineTokens = Math.max(0, seg.realTotal - sumEst);
      } else {
        systemBaselineTokens = Math.min(initialBaselineTokens, Math.max(0, seg.realTotal - sumEst));
        if (systemBaselineTokens === 0 && seg.cacheReadTokens > 0) {
          systemBaselineTokens = Math.min(seg.cacheReadTokens, seg.realTotal);
        }
      }
      const remaining = Math.max(0, seg.realTotal - systemBaselineTokens);
      const scale = sumEst > 0 ? remaining / sumEst : 1;
      for (const it of seg.items) {
        it.tokens = Math.max(1, Math.round(it.estTokens * scale));
        activeItems.push(it);
      }
      prevRealTotal = seg.realTotal;
    } else {
      const realDelta = seg.realTotal - prevRealTotal;
      if (realDelta > 0 && sumEst > 0) {
        const scale = realDelta / sumEst;
        for (const it of seg.items) {
          it.tokens = Math.max(0, Math.round(it.estTokens * scale));
          activeItems.push(it);
        }
      } else if (realDelta > 0 && seg.items.length === 0) {
        activeItems.push({
          stepIndex: seg.plannerStepIndex,
          category: 'system_message',
          toolName: null,
          label: `Dynamic System Context (#${seg.plannerStepIndex})`,
          chars: 0,
          estTokens: realDelta,
          tokens: realDelta,
          preview: 'Context injected by runtime between invocations',
          timestamp: '',
        });
      } else {
        for (const it of seg.items) {
          it.tokens = 0;
          activeItems.push(it);
        }
      }
      prevRealTotal = seg.realTotal;
    }
  }

  const pendingDeltaTokens = currentSegmentItems.reduce((acc, it) => acc + it.estTokens, 0);
  const latestSeg = segments[segments.length - 1] || null;
  const currentContextTokens = latestSeg ? latestSeg.realTotal : 0;
  const lastCacheReadTokens = latestSeg ? latestSeg.cacheReadTokens : 0;
  const lastUncachedInputTokens = latestSeg ? latestSeg.inputTokens : 0;
  const lastOutputTokens = latestSeg ? latestSeg.outputTokens : 0;

  const itemsTotal = activeItems.reduce((acc, it) => acc + (it.tokens || 0), 0);
  const drift = currentContextTokens - (systemBaselineTokens + itemsTotal);
  if (drift !== 0) {
    if (activeItems.length > 0) {
      let maxItem = activeItems[0];
      for (const it of activeItems) {
        if ((it.tokens || 0) > (maxItem.tokens || 0)) maxItem = it;
      }
      if ((maxItem.tokens || 0) + drift >= 0) maxItem.tokens += drift;
      else systemBaselineTokens = Math.max(0, systemBaselineTokens + drift);
    } else {
      systemBaselineTokens = Math.max(0, systemBaselineTokens + drift);
    }
  }

  const maxContextTokens = resolveModelMaxTokens(model, settings.modelLimits);
  const usagePct = maxContextTokens > 0 ? Number(((currentContextTokens / maxContextTokens) * 100).toFixed(2)) : 0;
  const cacheHitRate = currentContextTokens > 0 ? Number(((lastCacheReadTokens / currentContextTokens) * 100).toFixed(1)) : 0;

  // 5. Categories
  const CATEGORY_META = [
    { key: 'system_baseline', label: 'System Baseline (Prompt + Tools + Rules + Skills)', shortLabel: 'System Baseline', color: '#6366f1' },
    { key: 'tool_result', label: 'Tool Outputs (Files, Commands, MCP)', shortLabel: 'Tool Outputs', color: '#0ea5e9' },
    { key: 'tool_call', label: 'Tool Calls (Model Arguments)', shortLabel: 'Tool Calls', color: '#14b8a6' },
    { key: 'assistant_reply', label: 'Assistant Replies', shortLabel: 'Assistant', color: '#10b981' },
    { key: 'thinking', label: 'Model Thinking', shortLabel: 'Thinking', color: '#8b5cf6' },
    { key: 'user_input', label: 'User Messages', shortLabel: 'User Input', color: '#f59e0b' },
    { key: 'compaction_summary', label: 'Compaction Summary (/compact)', shortLabel: 'Compaction', color: '#ec4899' },
    { key: 'system_message', label: 'Runtime System Notices', shortLabel: 'System Notices', color: '#64748b' },
  ];

  const catTotals = new Map([['system_baseline', systemBaselineTokens]]);
  const catCounts = new Map([['system_baseline', systemBaselineTokens > 0 ? 1 : 0]]);
  for (const it of activeItems) {
    catTotals.set(it.category, (catTotals.get(it.category) || 0) + (it.tokens || 0));
    catCounts.set(it.category, (catCounts.get(it.category) || 0) + 1);
  }

  const categories = CATEGORY_META.map((meta) => {
    const tokens = catTotals.get(meta.key) || 0;
    const count = catCounts.get(meta.key) || 0;
    return {
      ...meta,
      tokens,
      count,
      shareOfContextPct: currentContextTokens > 0 ? Number(((tokens / currentContextTokens) * 100).toFixed(1)) : 0,
      shareOfWindowPct: maxContextTokens > 0 ? Number(((tokens / maxContextTokens) * 100).toFixed(2)) : 0,
    };
  }).filter((c) => c.tokens > 0 || c.key === 'system_baseline');

  // 6. Rich Tool Distribution (combines full-session call counts/errors + active-window calibrated tokens!)
  const toolWindowTokens = new Map();
  for (const it of activeItems) {
    if (it.category === 'tool_result' || it.category === 'tool_call') {
      const name = it.toolName || 'other';
      const e = toolWindowTokens.get(name) || { tokens: 0, resultTokens: 0, callTokens: 0, activeCalls: 0 };
      e.tokens += it.tokens || 0;
      if (it.category === 'tool_result') {
        e.resultTokens += it.tokens || 0;
        e.activeCalls++;
      } else {
        e.callTokens += it.tokens || 0;
      }
      toolWindowTokens.set(name, e);
    }
  }

  const allToolNames = new Set([...sessionToolStats.keys(), ...toolWindowTokens.keys()]);
  const totalToolTokens = [...toolWindowTokens.values()].reduce((a, b) => a + b.tokens, 0);

  const byTool = [...allToolNames]
    .map((name) => {
      const full = sessionToolStats.get(name) || { calls: 0, errors: 0, turnsUsed: 0 };
      const win = toolWindowTokens.get(name) || { tokens: 0, resultTokens: 0, callTokens: 0, activeCalls: 0 };
      const calls = full.calls || win.activeCalls;
      return {
        name,
        calls,
        activeCalls: win.activeCalls,
        turnsUsed: full.turnsUsed,
        errors: full.errors,
        tokens: win.tokens,
        resultTokens: win.resultTokens,
        callTokens: win.callTokens,
        avgTokensPerCall: win.activeCalls > 0 ? Math.round(win.tokens / win.activeCalls) : 0,
        callSharePct: totalToolCalls > 0 ? Number(((calls / totalToolCalls) * 100).toFixed(1)) : 0,
        tokenShareOfToolsPct: totalToolTokens > 0 ? Number(((win.tokens / totalToolTokens) * 100).toFixed(1)) : 0,
        shareOfContextPct: currentContextTokens > 0 ? Number(((win.tokens / currentContextTokens) * 100).toFixed(1)) : 0,
      };
    })
    .sort((a, b) => b.calls - a.calls || b.tokens - a.tokens)
    .slice(0, 20)
    .map((t, idx) => ({ ...t, color: TOOL_PALETTE[idx % TOOL_PALETTE.length] }));

  // 7. Top 25 heaviest items
  const topItems = [...activeItems]
    .filter((it) => (it.tokens || 0) > 0)
    .sort((a, b) => (b.tokens || 0) - (a.tokens || 0))
    .slice(0, 25)
    .map((it) => ({
      stepIndex: it.stepIndex,
      category: it.category,
      toolName: it.toolName,
      label: it.label,
      tokens: it.tokens,
      chars: it.chars,
      shareOfContextPct: currentContextTokens > 0 ? Number(((it.tokens / currentContextTokens) * 100).toFixed(1)) : 0,
      preview: it.preview,
      timestamp: it.timestamp,
    }));

  const compactTimeline =
    timeline.length > 100
      ? timeline.filter((_, i) => i === 0 || i === timeline.length - 1 || i % Math.ceil(timeline.length / 98) === 0 || timeline[i].isCompaction)
      : timeline;

  const sessionTotalTokens = cumulativeUncachedInputTokens + cumulativeCacheReadTokens + cumulativeOutputTokens;
  const sessionInAll = cumulativeUncachedInputTokens + cumulativeCacheReadTokens;
  const sessionCacheHitRate = sessionInAll > 0 ? Number(((cumulativeCacheReadTokens / sessionInAll) * 100).toFixed(1)) : 0;

  const baseResult = {
    ok: true,
    conversationId: targetId,
    title: sessionMeta?.title || `Session ${targetId.slice(0, 8)}`,
    runState: sessionMeta?.runState || '',
    updatedAt: sessionMeta?.updatedAt || new Date().toISOString(),
    isFullTranscript,
    model: model || 'unknown',
    summary: {
      currentContextTokens,
      maxContextTokens,
      remainingTokens: Math.max(0, maxContextTokens - currentContextTokens),
      usagePct,
      cacheReadTokens: lastCacheReadTokens,
      uncachedInputTokens: lastUncachedInputTokens,
      cacheHitRate,
      lastOutputTokens,
      pendingDeltaTokens,
      estimatedNextContextTokens: currentContextTokens + pendingDeltaTokens,
      // Real-time cumulative session token consumption
      sessionTotalTokens,
      cumulativeOutputTokens,
      cumulativeUncachedInputTokens,
      cumulativeCacheReadTokens,
      sessionCacheHitRate,
      sessionEstCostCny: Number((sessionCostUsd * 7.25).toFixed(2)),
      sessionCacheSavedCny: Number((sessionSavedUsd * 7.25).toFixed(2)),
      // Rich turn & tool statistics
      totalTurns: modelTurns,
      activeWindowTurns: segments.length,
      compactionCount: compactions.length,
      totalSteps: steps.length,
      turnStats: {
        conversationRounds: userTurns,
        userTurns,
        modelTurns,
        textReplyTurns,
        toolOnlyTurns: Math.max(0, modelTurns - textReplyTurns),
        toolCallTurns,
        totalToolCalls,
        uniqueTools: sessionToolStats.size,
        avgToolsPerCallTurn: toolCallTurns > 0 ? Number((totalToolCalls / toolCallTurns).toFixed(2)) : 0,
        avgModelTurnsPerUser: userTurns > 0 ? Number((modelTurns / userTurns).toFixed(1)) : 0,
        maxParallelTools,
        toolErrorCount,
        systemNoticeCount,
      },
    },
    categories,
    byTool,
    topItems,
    timeline: compactTimeline,
    compactions,
    configHints: inspectStaticConfigHints(),
    modelLimits: settings.modelLimits,
  };

  if (stat) {
    if (sessionAnalysisCache.size > 10) {
      sessionAnalysisCache.delete(sessionAnalysisCache.keys().next().value);
    }
    sessionAnalysisCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, limitsSig, result: baseResult });
  }

  return {
    ...baseResult,
    sessions: listing.sessions,
    accountUsage,
    computeMs: Number((performance.now() - t0).toFixed(2)),
  };
}
