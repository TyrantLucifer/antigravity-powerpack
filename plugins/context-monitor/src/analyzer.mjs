import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MODEL_LIMITS = {
  'gemini-4-neon-high': 1_000_000,
  'gemini-4-neon': 1_000_000,
  'gemini-4-hydrogen-tiered-high': 1_000_000,
  'gemini-4-pro': 1_000_000,
  'gemini-4-flash': 1_000_000,
  'gemini-3-pro': 1_000_000,
  'gemini-3-flash': 1_000_000,
  'gemini-2.5-pro': 1_000_000,
  'gemini-2.5-flash': 1_000_000,
  'claude-sonnet-4': 200_000,
  'claude-opus-4': 200_000,
  'claude-3-7-sonnet': 200_000,
  'gpt-5': 400_000,
  'gpt-4o': 128_000,
  default: 1_000_000,
};

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

export function loadSettings(dataDir) {
  const file = path.join(dataDir, 'settings.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      modelLimits: { ...DEFAULT_MODEL_LIMITS, ...(parsed.modelLimits || {}) },
    };
  } catch {
    return { modelLimits: { ...DEFAULT_MODEL_LIMITS } };
  }
}

export function saveSettings(dataDir, patch) {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadSettings(dataDir);
  const next = {
    modelLimits: {
      ...current.modelLimits,
      ...(patch.modelLimits || {}),
    },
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
    if (key !== 'default' && lower.includes(key.toLowerCase())) {
      return limit;
    }
  }
  if (lower.includes('claude')) return 200_000;
  if (lower.includes('gemini')) return 1_000_000;
  return modelLimits.default || 1_000_000;
}

/**
 * Estimate token count for mixed CJK / English / code text.
 * Used as relative weights and then calibrated against exact API token deltas.
 */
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
    try {
      return JSON.parse(val);
    } catch {
      return val.slice(1, -1);
    }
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

const jsonlStepsCache = new Map(); // filePath -> { mtimeMs, size, steps }
const quickSummaryCache = new Map(); // filePath -> { mtimeMs, size, raw }
let titleCache = { map: new Map(), fetchedAt: 0, inflight: null };

function parseJsonlFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const cached = jsonlStepsCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.steps;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n');
    const steps = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        steps.push(JSON.parse(trimmed));
      } catch {
        // Skip incomplete trailing line if currently being flushed
      }
    }
    if (jsonlStepsCache.size > 8) {
      const oldestKey = jsonlStepsCache.keys().next().value;
      jsonlStepsCache.delete(oldestKey);
    }
    jsonlStepsCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, steps });
    return steps;
  } catch {
    return [];
  }
}

async function fetchConversationTitles() {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return new Map();

  const now = Date.now();
  if (now - titleCache.fetchedAt < 30_000 && titleCache.fetchedAt > 0) {
    return titleCache.map;
  }

  const doFetch = async () => {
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
      if (!res.ok) return titleCache.map;
      const data = await res.json();
      const map = new Map();
      for (const c of data.conversations || []) {
        const title = c.annotations?.title || c.state?.summary || '';
        map.set(c.id, {
          title,
          runState: c.state?.runState || '',
          updateTime: c.state?.updateTime || '',
        });
      }
      titleCache.map = map;
      titleCache.fetchedAt = Date.now();
      return map;
    } catch {
      return titleCache.map;
    } finally {
      clearTimeout(timer);
      titleCache.inflight = null;
    }
  };

  if (titleCache.fetchedAt > 0) {
    if (!titleCache.inflight) titleCache.inflight = doFetch();
    return titleCache.map;
  }
  if (!titleCache.inflight) titleCache.inflight = doFetch();
  return titleCache.inflight;
}

function quickSessionSummary(filePath, id, mtimeMs, modelLimits, titleInfo, activeId) {
  // Read compact transcript.jsonl when available for fast listing
  const compactPath = filePath.endsWith('transcript_full.jsonl')
    ? path.join(path.dirname(filePath), 'transcript.jsonl')
    : filePath;
  const readPath = fs.existsSync(compactPath) ? compactPath : filePath;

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

      const raw = fs.readFileSync(readPath, 'utf8');
      const lines = raw.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let obj;
        try {
          obj = JSON.parse(trimmed);
        } catch {
          continue;
        }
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
  const cacheHitRate =
    currentContextTokens > 0 ? Number(((lastCache / currentContextTokens) * 100).toFixed(1)) : 0;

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

export async function listSessions(dataDir, limit = 25) {
  const settings = loadSettings(dataDir);
  const active = readActiveSession(dataDir);
  const titleMap = await fetchConversationTitles();

  const discovered = new Map();
  for (const brainRoot of BRAIN_DIRS) {
    if (!fs.existsSync(brainRoot)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const id = ent.name;
      const logDir = path.join(brainRoot, id, '.system_generated', 'logs');
      const fullPath = path.join(logDir, 'transcript_full.jsonl');
      const compactPath = path.join(logDir, 'transcript.jsonl');
      const target = fs.existsSync(fullPath) ? fullPath : fs.existsSync(compactPath) ? compactPath : null;
      if (!target) continue;
      try {
        const stat = fs.statSync(target);
        const existing = discovered.get(id);
        if (!existing || stat.mtimeMs > existing.mtimeMs) {
          discovered.set(id, { id, filePath: target, mtimeMs: stat.mtimeMs });
        }
      } catch {
        // ignore unreadable
      }
    }
  }

  const sorted = [...discovered.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit);

  const activeId = active?.conversationId || sorted[0]?.id || null;
  const sessions = [];
  for (const item of sorted) {
    const summary = quickSessionSummary(
      item.filePath,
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
    modelLimits: settings.modelLimits,
  };
}

function inspectStaticConfigHints() {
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
      if (fs.existsSync(candidate)) {
        const size = fs.statSync(candidate).size;
        ruleFiles.push({ name: path.basename(candidate), bytes: size });
      }
    } catch {}
  }

  return { userSkillCount, pluginCount, mcpServerCount, ruleFiles };
}

export async function analyzeSession(dataDir, requestedConversationId = null) {
  const listing = await listSessions(dataDir, 30);
  const settings = loadSettings(dataDir);
  const activeHint = readActiveSession(dataDir);

  let targetId = requestedConversationId || listing.activeConversationId;
  if (!targetId && listing.sessions.length > 0) {
    targetId = listing.sessions[0].id;
  }

  if (!targetId) {
    return {
      ok: false,
      error: 'No Antigravity session transcripts found.',
      sessions: listing.sessions,
      modelLimits: settings.modelLimits,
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
    };
  }

  const steps = parseJsonlFile(filePath);
  const isFullTranscript = filePath.endsWith('transcript_full.jsonl');

  // 1. Collect timeline & compactions across the entire session
  const timeline = [];
  const compactions = [];
  let model = '';
  let cumulativeOutputTokens = 0;
  let cumulativeUncachedInputTokens = 0;
  let cumulativeCacheReadTokens = 0;
  let firstPlannerIdx = -1;
  let lastCheckpointIdx = -1;

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.type === 'PLANNER_RESPONSE') {
      if (firstPlannerIdx === -1) firstPlannerIdx = i;
      if (s.model) model = s.model;
      const inp = s.input_tokens || 0;
      const cache = s.cache_read_tokens || 0;
      const out = s.output_tokens || 0;
      const total = inp + cache;
      cumulativeOutputTokens += out;
      cumulativeUncachedInputTokens += inp;
      cumulativeCacheReadTokens += cache;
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
        toolCallCount: Array.isArray(s.tool_calls) ? s.tool_calls.length : 0,
        isCompaction: false,
      });
    } else if (s.type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
      const preTotal = (s.input_tokens || 0) + (s.cache_read_tokens || 0);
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
        inputTokens: s.input_tokens || 0,
        cacheReadTokens: s.cache_read_tokens || 0,
        totalContextTokens: preTotal,
        outputTokens: s.output_tokens || 0,
        cacheHitRate: preTotal > 0 ? Number((((s.cache_read_tokens || 0) / preTotal) * 100).toFixed(1)) : 0,
        toolCallCount: 0,
        isCompaction: true,
      });
    }
  }

  // 2. Determine session baseline overhead from very first PLANNER_RESPONSE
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

  // 3. Walk active window (from last CHECKPOINT or step 0) and build raw items per turn segment
  const activeStartIdx = lastCheckpointIdx !== -1 ? lastCheckpointIdx : 0;
  const activeItems = [];
  const pendingToolCalls = [];

  // Segment items by the PLANNER_RESPONSE that next observes them so we can calibrate against exact deltas.
  const segments = [];
  let currentSegmentItems = [];

  for (let i = activeStartIdx; i < steps.length; i++) {
    const s = steps[i];
    const stepIndex = s.step_index ?? i;
    const mediaCount = Array.isArray(s.media) ? s.media.length : 0;

    if (s.type === 'CHECKPOINT') {
      const text = s.content || '';
      const est = estimateTokens(text, 0);
      currentSegmentItems.push({
        stepIndex,
        category: 'compaction_summary',
        toolName: null,
        label: `Compaction Summary (step #${stepIndex})`,
        chars: text.length,
        estTokens: est,
        preview: text.replace(/\s+/g, ' ').trim().slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'USER_INPUT') {
      const text = s.content || '';
      const est = estimateTokens(text, mediaCount);
      const snippet = cleanUserPromptSnippet(text);
      currentSegmentItems.push({
        stepIndex,
        category: 'user_input',
        toolName: null,
        label: snippet ? `User: ${snippet.slice(0, 64)}${snippet.length > 64 ? '…' : ''}` : `User input #${stepIndex}`,
        chars: text.length,
        estTokens: est,
        preview: snippet.slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'SYSTEM_MESSAGE') {
      const text = s.content || '';
      const est = estimateTokens(text, 0);
      currentSegmentItems.push({
        stepIndex,
        category: 'system_message',
        toolName: null,
        label: `System Notice (#${stepIndex})`,
        chars: text.length,
        estTokens: est,
        preview: text.replace(/\s+/g, ' ').trim().slice(0, 180),
        timestamp: s.created_at || '',
      });
    } else if (s.type === 'GENERIC') {
      const text = s.content || s.error || '';
      const est = estimateTokens(text, mediaCount);
      const matchedCall = pendingToolCalls.length > 0 ? pendingToolCalls.shift() : null;
      const toolName = matchedCall?.name || 'tool_output';
      currentSegmentItems.push({
        stepIndex,
        category: 'tool_result',
        toolName,
        label: matchedCall ? describeToolCall(matchedCall) : `Tool Output (#${stepIndex})`,
        chars: text.length,
        estTokens: est,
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

      // Queue this planner's output items for the NEXT segment (next model invocation sees them)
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
        // Thinking is logged for visibility; keep a lightweight weight unless needed for delta calibration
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

  // 4. Calibrate each observed segment against real API token counts
  let systemBaselineTokens = initialBaselineTokens;
  let prevRealTotal = 0;

  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx];
    const sumEst = seg.items.reduce((acc, it) => acc + it.estTokens, 0);

    if (idx === 0) {
      // First planner call in the active window: baseline + pre-turn items = seg.realTotal
      if (lastCheckpointIdx === -1) {
        systemBaselineTokens = Math.max(0, seg.realTotal - sumEst);
        const remaining = Math.max(0, seg.realTotal - systemBaselineTokens);
        const scale = sumEst > 0 ? remaining / sumEst : 1;
        for (const it of seg.items) {
          it.tokens = Math.max(1, Math.round(it.estTokens * scale));
          activeItems.push(it);
        }
      } else {
        // Post-compaction first call: baseline cannot exceed seg.realTotal
        systemBaselineTokens = Math.min(initialBaselineTokens, Math.max(0, seg.realTotal - sumEst));
        if (systemBaselineTokens === 0 && seg.cacheReadTokens > 0) {
          systemBaselineTokens = Math.min(seg.cacheReadTokens, seg.realTotal);
        }
        const remaining = Math.max(0, seg.realTotal - systemBaselineTokens);
        const scale = sumEst > 0 ? remaining / sumEst : 1;
        for (const it of seg.items) {
          it.tokens = Math.max(1, Math.round(it.estTokens * scale));
          activeItems.push(it);
        }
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
        // Unattributed growth (e.g. dynamic system injection)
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
        // realDelta <= 0 (e.g. context pruned or identical retry): assign 0 so total matches reality
        for (const it of seg.items) {
          it.tokens = 0;
          activeItems.push(it);
        }
      }
      prevRealTotal = seg.realTotal;
    }
  }

  // Trailing items after the last PLANNER_RESPONSE (not yet sent to the model)
  const pendingItems = currentSegmentItems.map((it) => ({ ...it, tokens: it.estTokens, pending: true }));
  const pendingDeltaTokens = pendingItems.reduce((acc, it) => acc + it.tokens, 0);

  // Add system baseline as an explicit category item
  const latestSeg = segments[segments.length - 1] || null;
  const currentContextTokens = latestSeg ? latestSeg.realTotal : 0;
  const lastCacheReadTokens = latestSeg ? latestSeg.cacheReadTokens : 0;
  const lastUncachedInputTokens = latestSeg ? latestSeg.inputTokens : 0;
  const lastOutputTokens = latestSeg ? latestSeg.outputTokens : 0;

  // Adjust rounding drift on activeItems so breakdown sums to exact currentContextTokens
  const itemsTotal = activeItems.reduce((acc, it) => acc + (it.tokens || 0), 0);
  const accountedTotal = systemBaselineTokens + itemsTotal;
  const drift = currentContextTokens - accountedTotal;
  if (drift !== 0) {
    if (activeItems.length > 0) {
      // Fold small rounding drift into the largest item, or system baseline if negative exceeds largest
      let maxItem = activeItems[0];
      for (const it of activeItems) {
        if ((it.tokens || 0) > (maxItem.tokens || 0)) maxItem = it;
      }
      if ((maxItem.tokens || 0) + drift >= 0) {
        maxItem.tokens += drift;
      } else {
        systemBaselineTokens = Math.max(0, systemBaselineTokens + drift);
      }
    } else {
      systemBaselineTokens = Math.max(0, systemBaselineTokens + drift);
    }
  }

  const maxContextTokens = resolveModelMaxTokens(model, settings.modelLimits);
  const usagePct = maxContextTokens > 0 ? Number(((currentContextTokens / maxContextTokens) * 100).toFixed(2)) : 0;
  const cacheHitRate =
    currentContextTokens > 0 ? Number(((lastCacheReadTokens / currentContextTokens) * 100).toFixed(1)) : 0;

  // 5. Aggregate by category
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

  const catTotals = new Map();
  const catCounts = new Map();
  catTotals.set('system_baseline', systemBaselineTokens);
  catCounts.set('system_baseline', systemBaselineTokens > 0 ? 1 : 0);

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

  // 6. Aggregate by Tool Name (tool_result + tool_call)
  const toolMap = new Map();
  for (const it of activeItems) {
    if (it.category === 'tool_result' || it.category === 'tool_call') {
      const name = it.toolName || 'other';
      const entry = toolMap.get(name) || { name, tokens: 0, resultTokens: 0, callTokens: 0, calls: 0 };
      entry.tokens += it.tokens || 0;
      if (it.category === 'tool_result') {
        entry.resultTokens += it.tokens || 0;
        entry.calls += 1;
      } else {
        entry.callTokens += it.tokens || 0;
      }
      toolMap.set(name, entry);
    }
  }
  const byTool = [...toolMap.values()]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 15)
    .map((t) => ({
      ...t,
      shareOfContextPct: currentContextTokens > 0 ? Number(((t.tokens / currentContextTokens) * 100).toFixed(1)) : 0,
    }));

  // 7. Top largest individual items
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

  // Cap timeline points cleanly if huge
  const compactTimeline =
    timeline.length > 100
      ? timeline.filter((_, i) => i === 0 || i === timeline.length - 1 || i % Math.ceil(timeline.length / 98) === 0 || timeline[i].isCompaction)
      : timeline;

  const sessionMeta = listing.sessions.find((s) => s.id === targetId) || null;

  return {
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
      cumulativeOutputTokens,
      cumulativeUncachedInputTokens,
      cumulativeCacheReadTokens,
      totalTurns: timeline.filter((t) => !t.isCompaction).length,
      activeWindowTurns: segments.length,
      compactionCount: compactions.length,
      totalSteps: steps.length,
    },
    categories,
    byTool,
    topItems,
    timeline: compactTimeline,
    compactions,
    configHints: inspectStaticConfigHints(),
    sessions: listing.sessions,
    modelLimits: settings.modelLimits,
  };
}
