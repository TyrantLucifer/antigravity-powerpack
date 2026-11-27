import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const COLUMNS = ['backlog', 'doing', 'review', 'done'];
export const PRIORITIES = ['P0', 'P1', 'P2'];

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

function boardFilePath(dataDir) {
  return path.join(dataDir, 'board.json');
}

export function loadBoard(dataDir) {
  const file = boardFilePath(dataDir);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { cards: [], updatedAt: new Date().toISOString() };
  }
}

export function saveBoard(dataDir, board) {
  fs.mkdirSync(dataDir, { recursive: true });
  const next = {
    cards: board.cards || [],
    updatedAt: new Date().toISOString(),
  };
  const file = boardFilePath(dataDir);
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

export function upsertCard(dataDir, input) {
  const board = loadBoard(dataDir);
  const now = new Date().toISOString();
  const id = input.id && String(input.id).trim() ? String(input.id).trim() : crypto.randomBytes(4).toString('hex');
  const existingIdx = board.cards.findIndex((c) => c.id === id);

  const normalizeColumn = (col, fallback = 'backlog') => (COLUMNS.includes(col) ? col : fallback);
  const normalizePriority = (p, fallback = 'P1') => (PRIORITIES.includes(p) ? p : fallback);
  const normalizeTags = (tags) => {
    if (Array.isArray(tags)) return [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 8);
    if (typeof tags === 'string') {
      return [...new Set(tags.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean))].slice(0, 8);
    }
    return undefined;
  };

  if (existingIdx !== -1) {
    const prev = board.cards[existingIdx];
    const tags = normalizeTags(input.tags);
    const updated = {
      ...prev,
      title: input.title !== undefined ? String(input.title).trim() || prev.title : prev.title,
      prompt: input.prompt !== undefined ? String(input.prompt) : prev.prompt,
      column: input.column !== undefined ? normalizeColumn(input.column, prev.column) : prev.column,
      priority: input.priority !== undefined ? normalizePriority(input.priority, prev.priority) : prev.priority,
      tags: tags !== undefined ? tags : prev.tags,
      model: input.model !== undefined ? String(input.model || '') : prev.model,
      conversationId:
        input.conversationId !== undefined
          ? input.conversationId
            ? String(input.conversationId).trim()
            : null
          : prev.conversationId,
      dispatchedAt: input.dispatchedAt !== undefined ? input.dispatchedAt : prev.dispatchedAt,
      updatedAt: now,
    };
    board.cards[existingIdx] = updated;
    saveBoard(dataDir, board);
    return updated;
  }

  const created = {
    id,
    title: String(input.title || 'Untitled Task').trim(),
    prompt: String(input.prompt || '').trim(),
    column: normalizeColumn(input.column, 'backlog'),
    priority: normalizePriority(input.priority, 'P1'),
    tags: normalizeTags(input.tags) || [],
    model: String(input.model || ''),
    conversationId: input.conversationId ? String(input.conversationId).trim() : null,
    createdAt: now,
    updatedAt: now,
    dispatchedAt: input.dispatchedAt || null,
  };
  board.cards.unshift(created);
  saveBoard(dataDir, board);
  return created;
}

export function deleteCard(dataDir, id) {
  const board = loadBoard(dataDir);
  const before = board.cards.length;
  board.cards = board.cards.filter((c) => c.id !== id);
  if (board.cards.length !== before) {
    saveBoard(dataDir, board);
    return true;
  }
  return false;
}

async function callConversationService(method, body) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function dispatchCardViaService(dataDir, cardId) {
  const board = loadBoard(dataDir);
  const card = board.cards.find((c) => c.id === cardId);
  if (!card) return { ok: false, error: `Card ${cardId} not found.` };

  const text = card.prompt?.trim()
    ? `【任务：${card.title}】\n\n${card.prompt.trim()}`
    : card.title;

  const payload = {
    title: card.title,
    tags: ['agent-kanban', ...card.tags.slice(0, 3)],
    prompt: [{ text }],
  };
  if (card.model && ['flash', 'flash_lite', 'pro'].includes(card.model)) {
    payload.model = card.model;
  }
  if (process.env.ANTIGRAVITY_PROJECT_ID) {
    payload.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
  }

  const res = await callConversationService('CreateConversation', payload);
  const convId = res?.conversation?.id;
  if (!convId) {
    return {
      ok: false,
      error: '当前运行环境未暴露 ConversationService 地址，请在右侧辅助栏打开看板点击派发，或复制任务指令手动启动会话。',
    };
  }

  const updated = upsertCard(dataDir, {
    id: card.id,
    column: 'doing',
    conversationId: convId,
    dispatchedAt: new Date().toISOString(),
  });
  return { ok: true, conversationId: convId, card: updated };
}

const telemetryCache = new Map(); // filePath -> { mtimeMs, size, data }
let convListCache = { map: new Map(), fetchedAt: 0, inflight: null };

async function getCachedConversationMap() {
  const now = Date.now();
  if (now - convListCache.fetchedAt < 15_000 && convListCache.fetchedAt > 0) {
    return convListCache.map;
  }
  const doFetch = async () => {
    const convListRes = await callConversationService('ListConversations', { pageSize: 50, includeArchived: false });
    const nextMap = new Map();
    for (const c of convListRes?.conversations || []) {
      nextMap.set(c.id, {
        id: c.id,
        title: c.annotations?.title || c.state?.summary || '',
        runState: c.state?.runState || '',
        updateTime: c.state?.updateTime || '',
      });
    }
    convListCache.map = nextMap;
    convListCache.fetchedAt = Date.now();
    convListCache.inflight = null;
    return nextMap;
  };
  // Stale-while-revalidate: if we already have cached data, return it immediately and refresh in background
  if (convListCache.fetchedAt > 0) {
    if (!convListCache.inflight) convListCache.inflight = doFetch().catch(() => { convListCache.inflight = null; });
    return convListCache.map;
  }
  if (!convListCache.inflight) convListCache.inflight = doFetch();
  return convListCache.inflight;
}

function readTranscriptTelemetry(conversationId) {
  for (const root of BRAIN_DIRS) {
    const file = path.join(root, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(file)) continue;
    try {
      const stat = fs.statSync(file);
      const cached = telemetryCache.get(file);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return { ...cached.data, recentlyActive: Date.now() - stat.mtimeMs < 20_000 };
      }
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      let turns = 0;
      let inputTokens = 0;
      let cacheReadTokens = 0;
      let outputTokens = 0;
      let model = '';
      let latestReply = '';
      let firstPrompt = '';
      let lastTs = new Date(stat.mtimeMs).toISOString();

      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        let obj;
        try {
          obj = JSON.parse(t);
        } catch {
          continue;
        }
        if (obj.created_at) lastTs = obj.created_at;
        if (!firstPrompt && obj.type === 'USER_INPUT' && obj.content) {
          const m = obj.content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
          firstPrompt = (m ? m[1] : obj.content).replace(/\s+/g, ' ').trim().slice(0, 80);
        } else if (obj.type === 'PLANNER_RESPONSE') {
          turns++;
          if (obj.model) model = obj.model;
          inputTokens += obj.input_tokens || 0;
          cacheReadTokens += obj.cache_read_tokens || 0;
          outputTokens += obj.output_tokens || 0;
          if (obj.content && obj.content.trim()) {
            latestReply = obj.content.replace(/\s+/g, ' ').trim().slice(0, 220);
          }
        }
      }

      const totalTokens = inputTokens + cacheReadTokens + outputTokens;
      // Reference blended cost estimate in USD -> CNY (7.25)
      const estCostUsd = (inputTokens / 1e6) * 2.0 + (cacheReadTokens / 1e6) * 0.2 + (outputTokens / 1e6) * 12.0;
      const recentlyActive = Date.now() - stat.mtimeMs < 20_000;

      const data = {
        found: true,
        turns,
        totalTokens,
        estCostCny: Number((estCostUsd * 7.25).toFixed(2)),
        model: model || 'unknown',
        latestReply,
        fallbackTitle: firstPrompt || `Session ${conversationId.slice(0, 8)}`,
        lastUpdatedAt: lastTs,
        recentlyActive,
      };
      telemetryCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
      return data;
    } catch {
      return null;
    }
  }
  return null;
}

function scanRecentTranscripts(limit = 20) {
  const map = new Map();
  for (const root of BRAIN_DIRS) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const file = path.join(root, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(file)) continue;
      try {
        const stat = fs.statSync(file);
        const prev = map.get(ent.name);
        if (!prev || stat.mtimeMs > prev.mtimeMs) {
          map.set(ent.name, { id: ent.name, mtimeMs: stat.mtimeMs });
        }
      } catch {}
    }
  }
  return [...map.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit);
}

export async function getEnrichedBoard(dataDir) {
  const board = loadBoard(dataDir);
  const convMetaMap = await getCachedConversationMap();

  const enrichedCards = board.cards.map((card) => {
    if (!card.conversationId) {
      return { ...card, session: null };
    }
    const meta = convMetaMap.get(card.conversationId);
    const tele = readTranscriptTelemetry(card.conversationId);
    const runState =
      meta?.runState || (tele?.recentlyActive ? 'RUN_STATE_RUNNING' : tele?.found ? 'RUN_STATE_IDLE' : 'UNKNOWN');

    return {
      ...card,
      session: {
        conversationId: card.conversationId,
        title: meta?.title || tele?.fallbackTitle || card.conversationId.slice(0, 8),
        runState,
        turns: tele?.turns || 0,
        totalTokens: tele?.totalTokens || 0,
        estCostCny: tele?.estCostCny || 0,
        model: tele?.model || '',
        latestReply: tele?.latestReply || '',
        lastUpdatedAt: meta?.updateTime || tele?.lastUpdatedAt || '',
      },
    };
  });

  // Build recent conversations list for binding dropdown
  const recentIds = scanRecentTranscripts(20);
  const recentConversations = recentIds.map((item) => {
    const meta = convMetaMap.get(item.id);
    const tele = readTranscriptTelemetry(item.id);
    return {
      id: item.id,
      title: meta?.title || tele?.fallbackTitle || `Session ${item.id.slice(0, 8)}`,
      runState: meta?.runState || (tele?.recentlyActive ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE'),
      turns: tele?.turns || 0,
      updatedAt: meta?.updateTime || tele?.lastUpdatedAt || new Date(item.mtimeMs).toISOString(),
    };
  });

  const counts = { backlog: 0, doing: 0, review: 0, done: 0 };
  let runningAgents = 0;
  for (const c of enrichedCards) {
    if (counts[c.column] !== undefined) counts[c.column]++;
    if (c.session?.runState === 'RUN_STATE_RUNNING') runningAgents++;
  }

  return {
    ok: true,
    updatedAt: board.updatedAt,
    counts,
    runningAgents,
    serviceDispatchAvailable: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN),
    cards: enrichedCards,
    recentConversations,
  };
}
