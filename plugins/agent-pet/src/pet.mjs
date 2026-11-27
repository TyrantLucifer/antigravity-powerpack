import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

// Ultra-fast incremental file cache: < 1.5ms on cached ticks, zero hooks!
const fileCache = new Map();

function petFile(dataDir) {
  return path.join(dataDir, 'pet.json');
}

function defaultProfile() {
  return {
    name: 'NekoByte',
    species: 'neko', // 'neko' | 'bot' | 'fox'
    theme: 'cyber', // 'cyber' | 'forest' | 'midnight'
    bonusXp: 0,
    snacksFed: 0,
    patsCount: 0,
    pomodorosDone: 0,
    lastFedAt: null,
  };
}

export function loadProfile(dataDir) {
  try {
    return { ...defaultProfile(), ...JSON.parse(fs.readFileSync(petFile(dataDir), 'utf8')) };
  } catch {
    return defaultProfile();
  }
}

export function saveProfile(dataDir, patch) {
  fs.mkdirSync(dataDir, { recursive: true });
  const next = { ...loadProfile(dataDir), ...patch };
  const target = petFile(dataDir);
  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, target);
  return next;
}

function localDayKey(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseSessionStats(filePath) {
  const stat = fs.statSync(filePath);
  const cached = fileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.stats;
  }

  let totalTokens = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let turns = 0;
  let toolCalls = 0;
  let nightTurns = 0;
  const days = new Set();
  const todayKey = localDayKey(Date.now());
  let todayTokens = 0;
  let todayTurns = 0;

  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  for (const line of lines) {
    if (!line.includes('PLANNER_RESPONSE')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type !== 'PLANNER_RESPONSE') continue;
    const inp = obj.input_tokens || 0;
    const cache = obj.cache_read_tokens || 0;
    const out = obj.output_tokens || 0;
    const tot = inp + cache + out;
    turns++;
    inputTokens += inp;
    cacheReadTokens += cache;
    outputTokens += out;
    totalTokens += tot;
    if (Array.isArray(obj.tool_calls)) toolCalls += obj.tool_calls.length;

    const ts = obj.created_at ? Date.parse(obj.created_at) : stat.mtimeMs;
    if (!Number.isNaN(ts)) {
      const dk = localDayKey(ts);
      days.add(dk);
      if (dk === todayKey) {
        todayTokens += tot;
        todayTurns++;
      }
      const hr = new Date(ts).getHours();
      if (hr >= 22 || hr < 5) nightTurns++;
    }
  }

  const stats = {
    mtimeMs: stat.mtimeMs,
    totalTokens,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    turns,
    toolCalls,
    nightTurns,
    todayTokens,
    todayTurns,
    days: [...days],
  };
  fileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, stats });
  return stats;
}

export function getPetSnapshot(dataDir) {
  const t0 = performance.now();
  const profile = loadProfile(dataDir);

  let totalTokens = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let totalTurns = 0;
  let totalToolCalls = 0;
  let nightTurns = 0;
  let todayTokens = 0;
  let todayTurns = 0;
  let sessions = 0;
  let latestMtimeMs = 0;
  const activeDaySet = new Set();

  for (const root of BRAIN_DIRS) {
    if (!fs.existsSync(root)) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const f = path.join(root, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(f)) continue;
      try {
        const s = parseSessionStats(f);
        sessions++;
        totalTokens += s.totalTokens;
        inputTokens += s.inputTokens;
        cacheReadTokens += s.cacheReadTokens;
        outputTokens += s.outputTokens;
        totalTurns += s.turns;
        totalToolCalls += s.toolCalls;
        nightTurns += s.nightTurns;
        todayTokens += s.todayTokens;
        todayTurns += s.todayTurns;
        if (s.mtimeMs > latestMtimeMs) latestMtimeMs = s.mtimeMs;
        for (const day of s.days) activeDaySet.add(day);
      } catch {}
    }
  }

  // Compute consecutive active streak
  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  if (!activeDaySet.has(localDayKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (activeDaySet.has(localDayKey(cursor.getTime()))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }

  const cacheHitRate =
    inputTokens + cacheReadTokens > 0
      ? Number(((cacheReadTokens / (inputTokens + cacheReadTokens)) * 100).toFixed(1))
      : 0;

  // RPG XP formula: tokens + sessions + streak + pomodoros + interactions
  const totalXp = Math.floor(
    totalTokens / 150_000 +
    sessions * 35 +
    streak * 120 +
    profile.pomodorosDone * 80 +
    profile.bonusXp
  );

  // Progressive level curve: XP needed for level L = 120 * L^1.45
  let level = 1;
  let xpForCurr = 0;
  let xpForNext = 120;
  while (totalXp >= xpForNext && level < 99) {
    level++;
    xpForCurr = xpForNext;
    xpForNext = Math.floor(120 * Math.pow(level, 1.55));
  }
  const levelProgressPct = Math.min(100, Math.max(0, Math.round(((totalXp - xpForCurr) / Math.max(1, xpForNext - xpForCurr)) * 100)));

  const stage =
    level >= 15 ? { id: 3, title: '赛博神兽' }
    : level >= 8 ? { id: 2, title: '极客搭档' }
    : level >= 3 ? { id: 1, title: '代码幼崽' }
    : { id: 0, title: '像素萌蛋' };

  const nowHr = new Date().getHours();
  const isNight = nowHr >= 22 || nowHr < 5;
  const isAgentWorking = latestMtimeMs > 0 && Date.now() - latestMtimeMs < 18_000;
  const cacheBuff = cacheHitRate >= 85;

  const moodScore = Math.min(
    100,
    55 +
      (todayTurns > 0 ? 15 : 0) +
      (cacheBuff ? 15 : 0) +
      (streak >= 3 ? 10 : 0) +
      Math.min(10, profile.patsCount + profile.snacksFed)
  );

  const achievements = [
    { id: 'cache_master', icon: '⚡', title: '缓存魔术师', desc: '全局缓存命中率 ≥ 85%', unlocked: cacheHitRate >= 85 },
    { id: 'million_club', icon: '💎', title: '千万 Token 俱乐部', desc: '累计 Token ≥ 10M', unlocked: totalTokens >= 10_000_000 },
    { id: 'streak_5', icon: '🔥', title: '连签狂魔', desc: '连续活跃 ≥ 5 天', unlocked: streak >= 5 },
    { id: 'night_owl', icon: '🦉', title: '深夜代码守护者', desc: '22:00-05:00 调用 ≥ 20 轮', unlocked: nightTurns >= 20 },
    { id: 'tool_smith', icon: '🛠️', title: '工具编排大师', desc: '累计工具调用 ≥ 200 次', unlocked: totalToolCalls >= 200 },
    { id: 'pomo_zen', icon: '🍅', title: '心流专注者', desc: '完成至少 1 次番茄专注', unlocked: profile.pomodorosDone >= 1 },
  ];

  return {
    ok: true,
    scanMs: Number((performance.now() - t0).toFixed(2)),
    profile,
    rpg: {
      level,
      totalXp,
      xpForCurr,
      xpForNext,
      levelProgressPct,
      stage,
      moodScore,
      cacheBuff,
      isNight,
      isAgentWorking,
    },
    telemetry: {
      sessions,
      totalTurns,
      totalTokens,
      todayTokens,
      todayTurns,
      cacheHitRate,
      streak,
      totalToolCalls,
    },
    achievements,
  };
}
