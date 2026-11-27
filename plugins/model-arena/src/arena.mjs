import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

const DEFAULT_MODELS = ['flash_lite', 'flash', 'pro'];
const transcriptCache = new Map();

function arenaFile(dataDir) {
  return path.join(dataDir, 'arena.json');
}

export function loadArena(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(arenaFile(dataDir), 'utf8'));
    return {
      matches: Array.isArray(parsed.matches) ? parsed.matches : [],
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { matches: [], updatedAt: new Date().toISOString() };
  }
}

export function saveArena(dataDir, arena) {
  fs.mkdirSync(dataDir, { recursive: true });
  const next = { matches: (arena.matches || []).slice(0, 30), updatedAt: new Date().toISOString() };
  const target = arenaFile(dataDir);
  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, target);
  return next;
}

async function callConversationService(method, body, timeoutMs = 4000) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return { ok: false, error: 'ConversationService env not present' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, data: await res.json() };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function estimateCostCny(model, inp, cache, out) {
  const low = (model || '').toLowerCase();
  let rates = { i: 2.0, c: 0.2, o: 12.0 };
  if (low.includes('flash') || low.includes('lite') || low.includes('hydrogen')) rates = { i: 0.5, c: 0.05, o: 3.0 };
  else if (low.includes('opus')) rates = { i: 5.0, c: 0.5, o: 25.0 };
  else if (low.includes('sonnet')) rates = { i: 3.0, c: 0.3, o: 15.0 };
  const usd = (inp / 1e6) * rates.i + (cache / 1e6) * rates.c + (out / 1e6) * rates.o;
  return Number((usd * 7.25).toFixed(3));
}

function readTranscriptCached(conversationId) {
  for (const root of BRAIN_DIRS) {
    const file = path.join(root, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(file)) continue;
    try {
      const stat = fs.statSync(file);
      const cached = transcriptCache.get(file);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.info;

      const lines = fs.readFileSync(file, 'utf8').split('\n');
      let model = '';
      let inputTokens = 0;
      let cacheReadTokens = 0;
      let outputTokens = 0;
      let turns = 0;
      let firstTs = 0;
      let lastTs = 0;
      const replyParts = [];

      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        let obj;
        try { obj = JSON.parse(t); } catch { continue; }
        const ts = obj.created_at ? Date.parse(obj.created_at) : 0;
        if (ts) {
          if (!firstTs) firstTs = ts;
          lastTs = ts;
        }
        if (obj.type === 'PLANNER_RESPONSE') {
          turns++;
          if (obj.model) model = obj.model;
          inputTokens += obj.input_tokens || 0;
          cacheReadTokens += obj.cache_read_tokens || 0;
          outputTokens += obj.output_tokens || 0;
          if (obj.content && obj.content.trim()) replyParts.push(obj.content.trim());
        }
      }

      const elapsedSec = firstTs && lastTs && lastTs > firstTs
        ? Number(((lastTs - firstTs) / 1000).toFixed(1))
        : null;
      const totalTokens = inputTokens + cacheReadTokens + outputTokens;
      const speedTps = elapsedSec && elapsedSec > 0 && outputTokens > 0
        ? Number((outputTokens / elapsedSec).toFixed(1))
        : null;
      const reply = replyParts.length ? replyParts[replyParts.length - 1] : '';
      const info = {
        found: true,
        model,
        turns,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalTokens,
        estCostCny: estimateCostCny(model, inputTokens, cacheReadTokens, outputTokens),
        elapsedSec,
        speedTps,
        reply: reply.length > 8000 ? reply.slice(0, 8000) + '\n…(truncated)' : reply,
        recentlyActive: Date.now() - stat.mtimeMs < 15_000,
      };
      transcriptCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info });
      return info;
    } catch {
      return null;
    }
  }
  return null;
}

export function discoverAvailableModels() {
  const models = new Set(DEFAULT_MODELS);
  for (const root of BRAIN_DIRS) {
    if (!fs.existsSync(root)) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs.slice(0, 20)) {
      if (!d.isDirectory()) continue;
      const f = path.join(root, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(f)) continue;
      const info = readTranscriptCached(d.name);
      if (info?.model) models.add(info.model);
    }
  }
  return [...models];
}

export async function startArenaMatch(dataDir, { prompt, models, blind = false }) {
  const cleanPrompt = String(prompt || '').trim();
  const modelList = [...new Set((models || []).map((m) => String(m).trim()).filter(Boolean))].slice(0, 4);
  if (!cleanPrompt) return { ok: false, error: '请输入 PK 题目 Prompt。' };
  if (modelList.length < 2) return { ok: false, error: '请至少选择 2 个模型进行并发 PK。' };

  const matchId = crypto.randomBytes(4).toString('hex');
  const createdAt = new Date().toISOString();

  // Launch all contenders concurrently via Promise.all!
  const launches = await Promise.all(
    modelList.map(async (model, idx) => {
      const payload = {
        title: `[Arena] ${cleanPrompt.slice(0, 42)} (${model})`,
        model,
        tags: ['model-arena', `match:${matchId}`],
        prompt: [{ text: cleanPrompt }],
      };
      if (process.env.ANTIGRAVITY_PROJECT_ID) payload.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
      const res = await callConversationService('CreateConversation', payload, 5000);
      return {
        slot: String.fromCharCode(65 + idx), // A, B, C, D
        requestedModel: model,
        conversationId: res.ok ? res.data?.conversation?.id || null : null,
        launchError: res.ok ? '' : res.error || 'Launch failed',
      };
    })
  );

  const succeeded = launches.filter((l) => l.conversationId);
  if (succeeded.length === 0) {
    return {
      ok: false,
      error: `无法调用 ConversationService 并发创建会话（${launches[0]?.launchError || '未检测到 LS 环境'}）。你仍可通过「对比已有会话」模式进行 PK。`,
    };
  }

  const arena = loadArena(dataDir);
  const match = {
    id: matchId,
    prompt: cleanPrompt,
    blind: Boolean(blind),
    revealed: !blind,
    winnerSlot: null,
    createdAt,
    contenders: launches,
  };
  arena.matches.unshift(match);
  saveArena(dataDir, arena);
  return { ok: true, matchId };
}

export function voteWinner(dataDir, matchId, winnerSlot) {
  const arena = loadArena(dataDir);
  const match = arena.matches.find((m) => m.id === matchId);
  if (!match) return { ok: false, error: 'Match not found' };
  match.winnerSlot = winnerSlot;
  match.revealed = true;
  saveArena(dataDir, arena);
  return { ok: true };
}

export function deleteMatch(dataDir, matchId) {
  const arena = loadArena(dataDir);
  arena.matches = arena.matches.filter((m) => m.id !== matchId);
  saveArena(dataDir, arena);
  return { ok: true };
}

export async function getArenaState(dataDir, activeMatchId = null) {
  const arena = loadArena(dataDir);
  const targetMatch = activeMatchId
    ? arena.matches.find((m) => m.id === activeMatchId) || arena.matches[0] || null
    : arena.matches[0] || null;

  let enrichedActive = null;
  let anyRunning = false;

  if (targetMatch) {
    const contenders = await Promise.all(
      targetMatch.contenders.map(async (c) => {
        if (!c.conversationId) {
          return {
            ...c,
            actualModel: c.requestedModel,
            runState: 'ERROR',
            reply: '',
            turns: 0,
            totalTokens: 0,
            outputTokens: 0,
            estCostCny: 0,
            elapsedSec: null,
            speedTps: null,
          };
        }
        const [convRes, tele] = await Promise.all([
          callConversationService('GetConversation', { conversationId: c.conversationId }, 1500),
          Promise.resolve(readTranscriptCached(c.conversationId)),
        ]);
        const runState =
          convRes.ok && convRes.data?.state?.runState
            ? convRes.data.state.runState
            : tele?.recentlyActive
            ? 'RUN_STATE_RUNNING'
            : tele?.found
            ? 'RUN_STATE_IDLE'
            : 'RUN_STATE_RUNNING';
        if (runState === 'RUN_STATE_RUNNING') anyRunning = true;

        return {
          ...c,
          actualModel: tele?.model || c.requestedModel,
          runState,
          reply: tele?.reply || '',
          turns: tele?.turns || 0,
          totalTokens: tele?.totalTokens || 0,
          outputTokens: tele?.outputTokens || 0,
          estCostCny: tele?.estCostCny || 0,
          elapsedSec: tele?.elapsedSec ?? null,
          speedTps: tele?.speedTps ?? null,
        };
      })
    );

    // Compute fastest & cheapest awards among completed contenders
    const finished = contenders.filter((c) => c.runState === 'RUN_STATE_IDLE' && c.outputTokens > 0);
    const fastestSlot = finished.length >= 2
      ? [...finished].sort((a, b) => (b.speedTps || 0) - (a.speedTps || 0))[0]?.slot
      : null;
    const cheapestSlot = finished.length >= 2
      ? [...finished].sort((a, b) => a.estCostCny - b.estCostCny)[0]?.slot
      : null;

    enrichedActive = {
      ...targetMatch,
      anyRunning,
      fastestSlot,
      cheapestSlot,
      contenders,
    };
  }

  // Compute Leaderboard from voted matches
  const stats = new Map();
  for (const m of arena.matches) {
    if (!m.winnerSlot) continue;
    for (const c of m.contenders) {
      const key = c.requestedModel;
      const s = stats.get(key) || { model: key, wins: 0, games: 0 };
      s.games++;
      if (c.slot === m.winnerSlot) s.wins++;
      stats.set(key, s);
    }
  }
  const leaderboard = [...stats.values()]
    .map((s) => ({ ...s, winRate: Math.round((s.wins / Math.max(1, s.games)) * 100) }))
    .sort((a, b) => b.winRate - a.winRate || b.wins - a.wins);

  return {
    ok: true,
    serviceAvailable: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN),
    availableModels: discoverAvailableModels(),
    activeMatch: enrichedActive,
    history: arena.matches.map((m) => ({
      id: m.id,
      prompt: m.prompt.slice(0, 72),
      models: m.contenders.map((c) => c.requestedModel),
      winnerSlot: m.winnerSlot,
      createdAt: m.createdAt,
    })),
    leaderboard,
  };
}
