import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeTurnCostUsd, loadPricing, resolveModelRate } from './pricing.mjs';

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

// In-memory file parse cache keyed by filePath -> { mtimeMs, size, turns }
const fileCache = new Map();

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toLocalDateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toLocalMonthKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function toLocalYearKey(d) {
  return String(d.getFullYear());
}

/** ISO week key YYYY-Www in local calendar */
function toLocalWeekKey(d) {
  const tmp = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayNum = (tmp.getDay() + 6) % 7; // Monday = 0
  tmp.setDate(tmp.getDate() - dayNum + 3); // Nearest Thursday
  const isoYear = tmp.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Day = (jan4.getDay() + 6) % 7;
  const firstThursday = new Date(isoYear, 0, 4 - jan4Day + 3);
  const weekNo = 1 + Math.round((tmp - firstThursday) / 604800000);
  return `${isoYear}-W${pad2(weekNo)}`;
}

function bucketKeyForDate(d, granularity) {
  if (granularity === 'week') return toLocalWeekKey(d);
  if (granularity === 'month') return toLocalMonthKey(d);
  if (granularity === 'year') return toLocalYearKey(d);
  return toLocalDateKey(d);
}

function formatBucketLabel(key, granularity) {
  if (granularity === 'day') return key.slice(5); // MM-DD
  if (granularity === 'week') return key.slice(5); // Www
  if (granularity === 'month') return key; // YYYY-MM
  return key; // YYYY
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return null;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.floor((sortedArr.length - 1) * p)));
  return sortedArr[idx];
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

/**
 * Estimate TTFT (seconds) from latency/output pairs transparently:
 * 1) Prefer median latency of short responses (output_tokens <= 120) when >= 3 samples exist.
 * 2) Otherwise fit a robust linear intercept (dt ≈ ttft + output_tokens / decodeRate) clamped to [0.4s, P50].
 */
function estimateTtftSec(pairs) {
  if (!pairs.length) return null;
  const shortDts = pairs.filter((p) => p.outputTokens <= 120).map((p) => p.durationSec);
  if (shortDts.length >= 3) {
    return Number(median(shortDts).toFixed(2));
  }
  const dts = pairs.map((p) => p.durationSec).sort((a, b) => a - b);
  const p50 = percentile(dts, 0.5);
  if (pairs.length >= 4) {
    // Simple least squares intercept on (outputTokens, durationSec)
    const n = pairs.length;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    for (const p of pairs) {
      sumX += p.outputTokens;
      sumY += p.durationSec;
      sumXX += p.outputTokens * p.outputTokens;
      sumXY += p.outputTokens * p.durationSec;
    }
    const denom = n * sumXX - sumX * sumX;
    if (denom > 0) {
      const slope = (n * sumXY - sumX * sumY) / denom;
      if (slope > 0 && slope < 0.5) {
        const intercept = (sumY - slope * sumX) / n;
        if (intercept >= 0.3 && intercept <= p50) {
          return Number(intercept.toFixed(2));
        }
      }
    }
  }
  if (shortDts.length > 0) {
    return Number(median(shortDts).toFixed(2));
  }
  // Fallback: P15 of observed turn latencies as conservative upper bound of initial latency
  return Number(percentile(dts, 0.15).toFixed(2));
}

function loadHookLatencies(dataDir) {
  const file = path.join(dataDir, 'latency_log.jsonl');
  const byConv = new Map();
  if (!fs.existsSync(file)) return byConv;
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      try {
        const rec = JSON.parse(t);
        if (!rec.conversationId || !rec.latencyMs) continue;
        let list = byConv.get(rec.conversationId);
        if (!list) {
          list = [];
          byConv.set(rec.conversationId, list);
        }
        list.push(rec);
      } catch {}
    }
  } catch {}
  return byConv;
}

function parseTranscriptTurns(filePath, conversationId, hookRecords) {
  const stat = fs.statSync(filePath);
  const hookCount = hookRecords ? hookRecords.length : 0;
  const cached = fileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.hookCount === hookCount) {
    return cached.turns;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const steps = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      steps.push(JSON.parse(trimmed));
    } catch {}
  }

  // Index hook ms records by approximate step start time for high-res matching
  const usedHooks = new Set();
  const turns = [];

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.type !== 'PLANNER_RESPONSE' && s.type !== 'CHECKPOINT') continue;

    const inputTokens = Number(s.input_tokens || 0);
    const cacheReadTokens = Number(s.cache_read_tokens || 0);
    const outputTokens = Number(s.output_tokens || 0);
    if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) continue;

    const tsMs = s.created_at ? Date.parse(s.created_at) : stat.mtimeMs;
    if (Number.isNaN(tsMs)) continue;

    const model = s.model || (s.type === 'CHECKPOINT' ? 'checkpoint' : 'unknown');

    // Determine turn generation duration:
    // Priority 1: Hook millisecond log for non-tool turns (endMs - startMs)
    // Priority 2: Transcript next-step timestamp delta when next step is immediately a tool result (GENERIC / ERROR_MESSAGE)
    let durationSec = null;
    let timingSource = null;

    const hasToolCalls = Array.isArray(s.tool_calls) && s.tool_calls.length > 0;
    if (hasToolCalls && i + 1 < steps.length) {
      const next = steps[i + 1];
      if ((next.type === 'GENERIC' || next.type === 'ERROR_MESSAGE') && next.created_at && s.created_at) {
        const t2 = Date.parse(next.created_at);
        if (!Number.isNaN(t2)) {
          const dt = (t2 - tsMs) / 1000;
          if (dt >= 0.5 && dt <= 180) {
            durationSec = dt;
            timingSource = 'transcript';
          }
        }
      }
    }

    if (durationSec === null && !hasToolCalls && hookRecords && hookRecords.length > 0) {
      // Match hook record closest to tsMs within ±15s
      let bestIdx = -1;
      let bestDiff = 15_000;
      for (let h = 0; h < hookRecords.length; h++) {
        if (usedHooks.has(h)) continue;
        const diff = Math.abs(hookRecords[h].startMs - tsMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = h;
        }
      }
      if (bestIdx !== -1) {
        usedHooks.add(bestIdx);
        const dt = hookRecords[bestIdx].latencyMs / 1000;
        if (dt >= 0.2 && dt <= 180) {
          durationSec = dt;
          timingSource = 'hook_ms';
        }
      }
    }

    turns.push({
      conversationId,
      stepIndex: s.step_index ?? i,
      tsMs,
      model,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalTokens: inputTokens + cacheReadTokens + outputTokens,
      durationSec,
      timingSource,
      isCheckpoint: s.type === 'CHECKPOINT',
    });
  }

  fileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, hookCount, turns });
  return turns;
}

function collectAllTurns(dataDir) {
  const hookMap = loadHookLatencies(dataDir);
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
      const compactPath = path.join(logDir, 'transcript.jsonl');
      const fullPath = path.join(logDir, 'transcript_full.jsonl');
      const target = fs.existsSync(compactPath) ? compactPath : fs.existsSync(fullPath) ? fullPath : null;
      if (!target) continue;
      try {
        const stat = fs.statSync(target);
        const existing = discovered.get(id);
        if (!existing || stat.mtimeMs > existing.mtimeMs) {
          discovered.set(id, { id, filePath: target, mtimeMs: stat.mtimeMs });
        }
      } catch {}
    }
  }

  const allTurns = [];
  for (const item of discovered.values()) {
    try {
      const turns = parseTranscriptTurns(item.filePath, item.id, hookMap.get(item.id));
      for (const t of turns) allTurns.push(t);
    } catch {}
  }

  return {
    turns: allTurns,
    totalDiscoveredSessions: discovered.size,
  };
}

function buildMetricsFromTurns(turns, pricing) {
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let inputCostUsd = 0;
  let cacheCostUsd = 0;
  let outputCostUsd = 0;
  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;

  const sessionSet = new Set();
  const activeDaySet = new Set();
  const timingPairs = [];
  let hookTimingCount = 0;

  const modelMap = new Map();

  for (const t of turns) {
    const rate = resolveModelRate(t.model, pricing);
    const cost = computeTurnCostUsd(t.inputTokens, t.cacheReadTokens, t.outputTokens, rate);

    inputTokens += t.inputTokens;
    cacheReadTokens += t.cacheReadTokens;
    outputTokens += t.outputTokens;
    totalTokens += t.totalTokens;
    inputCostUsd += cost.inputCostUsd;
    cacheCostUsd += cost.cacheCostUsd;
    outputCostUsd += cost.outputCostUsd;
    totalCostUsd += cost.totalCostUsd;
    cacheSavingsUsd += cost.cacheSavingsUsd;

    sessionSet.add(t.conversationId);
    activeDaySet.add(toLocalDateKey(new Date(t.tsMs)));

    if (t.durationSec !== null && t.outputTokens > 0) {
      timingPairs.push({ durationSec: t.durationSec, outputTokens: t.outputTokens });
      if (t.timingSource === 'hook_ms') hookTimingCount++;
    }

    let m = modelMap.get(t.model);
    if (!m) {
      m = {
        model: t.model,
        turns: 0,
        sessions: new Set(),
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        totalCostUsd: 0,
        cacheSavingsUsd: 0,
        timingPairs: [],
        rate,
      };
      modelMap.set(t.model, m);
    }
    m.turns++;
    m.sessions.add(t.conversationId);
    m.inputTokens += t.inputTokens;
    m.cacheReadTokens += t.cacheReadTokens;
    m.outputTokens += t.outputTokens;
    m.totalTokens += t.totalTokens;
    m.totalCostUsd += cost.totalCostUsd;
    m.cacheSavingsUsd += cost.cacheSavingsUsd;
    if (t.durationSec !== null && t.outputTokens > 0) {
      m.timingPairs.push({ durationSec: t.durationSec, outputTokens: t.outputTokens });
    }
  }

  const dts = timingPairs.map((p) => p.durationSec).sort((a, b) => a - b);
  const perTurnSpeeds = timingPairs.filter((p) => p.outputTokens >= 20).map((p) => p.outputTokens / p.durationSec);
  const sumTimedOut = timingPairs.reduce((a, b) => a + b.outputTokens, 0);
  const sumTimedDur = timingPairs.reduce((a, b) => a + b.durationSec, 0);

  const totalInputAll = inputTokens + cacheReadTokens;
  const cacheHitRate = totalInputAll > 0 ? Number(((cacheReadTokens / totalInputAll) * 100).toFixed(1)) : 0;

  const byModel = [...modelMap.values()]
    .map((m) => {
      const mDts = m.timingPairs.map((p) => p.durationSec).sort((a, b) => a - b);
      const mSpeeds = m.timingPairs.filter((p) => p.outputTokens >= 20).map((p) => p.outputTokens / p.durationSec);
      const mSumOut = m.timingPairs.reduce((a, b) => a + b.outputTokens, 0);
      const mSumDur = m.timingPairs.reduce((a, b) => a + b.durationSec, 0);
      const mInAll = m.inputTokens + m.cacheReadTokens;
      return {
        model: m.model,
        turns: m.turns,
        sessions: m.sessions.size,
        inputTokens: m.inputTokens,
        cacheReadTokens: m.cacheReadTokens,
        outputTokens: m.outputTokens,
        totalTokens: m.totalTokens,
        sharePct: totalTokens > 0 ? Number(((m.totalTokens / totalTokens) * 100).toFixed(1)) : 0,
        cacheHitRate: mInAll > 0 ? Number(((m.cacheReadTokens / mInAll) * 100).toFixed(1)) : 0,
        totalCostUsd: Number(m.totalCostUsd.toFixed(4)),
        cacheSavingsUsd: Number(m.cacheSavingsUsd.toFixed(4)),
        estTtftSec: estimateTtftSec(m.timingPairs),
        p50LatencySec: mDts.length ? Number(percentile(mDts, 0.5).toFixed(2)) : null,
        weightedSpeedTps: mSumDur > 0 ? Number((mSumOut / mSumDur).toFixed(1)) : null,
        medianSpeedTps: mSpeeds.length ? Number(median(mSpeeds).toFixed(1)) : null,
        timedSamples: m.timingPairs.length,
        rate: m.rate,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  return {
    turns: turns.length,
    sessions: sessionSet.size,
    activeDays: activeDaySet.size,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens,
    cacheHitRate,
    inputCostUsd: Number(inputCostUsd.toFixed(4)),
    cacheCostUsd: Number(cacheCostUsd.toFixed(4)),
    outputCostUsd: Number(outputCostUsd.toFixed(4)),
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    cacheSavingsUsd: Number(cacheSavingsUsd.toFixed(4)),
    estTtftSec: estimateTtftSec(timingPairs),
    p50LatencySec: dts.length ? Number(percentile(dts, 0.5).toFixed(2)) : null,
    p90LatencySec: dts.length ? Number(percentile(dts, 0.9).toFixed(2)) : null,
    weightedSpeedTps: sumTimedDur > 0 ? Number((sumTimedOut / sumTimedDur).toFixed(1)) : null,
    medianSpeedTps: perTurnSpeeds.length ? Number(median(perTurnSpeeds).toFixed(1)) : null,
    timedSamples: timingPairs.length,
    hookTimingCount,
    byModel,
  };
}

function buildHeatmapDays(dailyMap, endYear = null) {
  const now = new Date();
  let startDate;
  let endDate;

  if (endYear && Number.isInteger(endYear)) {
    startDate = new Date(endYear, 0, 1);
    endDate = new Date(endYear, 11, 31);
  } else {
    // Trailing 52 weeks ending today (aligned to Sunday start for clean GitHub grid)
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - 364);
    // Align back to Sunday
    startDate.setDate(startDate.getDate() - startDate.getDay());
  }

  const days = [];
  const cur = new Date(startDate);
  while (cur <= endDate) {
    const key = toLocalDateKey(cur);
    const agg = dailyMap.get(key);
    days.push({
      date: key,
      dow: cur.getDay(), // 0=Sun..6=Sat
      month: cur.getMonth() + 1,
      day: cur.getDate(),
      totalTokens: agg ? agg.totalTokens : 0,
      inputTokens: agg ? agg.inputTokens : 0,
      cacheReadTokens: agg ? agg.cacheReadTokens : 0,
      outputTokens: agg ? agg.outputTokens : 0,
      totalCostUsd: agg ? Number(agg.totalCostUsd.toFixed(4)) : 0,
      sessions: agg ? agg.sessions.size : 0,
      turns: agg ? agg.turns : 0,
    });
    cur.setDate(cur.getDate() + 1);
  }
  return {
    startDate: toLocalDateKey(startDate),
    endDate: toLocalDateKey(endDate),
    days,
  };
}

function generateContinuousBucketKeys(granularity, now, count, existingKeys) {
  const keys = [];
  if (granularity === 'day') {
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      keys.push(toLocalDateKey(d));
    }
  } else if (granularity === 'week') {
    const seen = new Set();
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i * 7);
      const k = toLocalWeekKey(d);
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  } else if (granularity === 'month') {
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      keys.push(toLocalMonthKey(d));
    }
  } else {
    // year: include all years with data + current year
    const yearSet = new Set(existingKeys);
    yearSet.add(String(now.getFullYear()));
    return [...yearSet].sort();
  }
  return keys;
}

export function getAnalyticsReport(dataDir, options = {}) {
  const granularity = ['day', 'week', 'month', 'year'].includes(options.granularity)
    ? options.granularity
    : 'day';
  const selectedBucket = typeof options.bucket === 'string' && options.bucket.trim() ? options.bucket.trim() : null;
  const heatmapYear = options.heatmapYear ? Number(options.heatmapYear) : null;

  const pricing = loadPricing(dataDir);
  const { turns } = collectAllTurns(dataDir);

  // Pre-aggregate daily map (for heatmap + streak) and granularity bucket map
  const dailyMap = new Map();
  const bucketTurnsMap = new Map();
  const availableYears = new Set();
  const allSeenModels = new Set();

  for (const t of turns) {
    allSeenModels.add(t.model);
    const d = new Date(t.tsMs);
    const dayKey = toLocalDateKey(d);
    const yearNum = d.getFullYear();
    availableYears.add(yearNum);

    const rate = resolveModelRate(t.model, pricing);
    const cost = computeTurnCostUsd(t.inputTokens, t.cacheReadTokens, t.outputTokens, rate);

    let dayAgg = dailyMap.get(dayKey);
    if (!dayAgg) {
      dayAgg = {
        date: dayKey,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        totalCostUsd: 0,
        sessions: new Set(),
        turns: 0,
      };
      dailyMap.set(dayKey, dayAgg);
    }
    dayAgg.inputTokens += t.inputTokens;
    dayAgg.cacheReadTokens += t.cacheReadTokens;
    dayAgg.outputTokens += t.outputTokens;
    dayAgg.totalTokens += t.totalTokens;
    dayAgg.totalCostUsd += cost.totalCostUsd;
    dayAgg.sessions.add(t.conversationId);
    dayAgg.turns++;

    const bKey = bucketKeyForDate(d, granularity);
    let bList = bucketTurnsMap.get(bKey);
    if (!bList) {
      bList = [];
      bucketTurnsMap.set(bKey, bList);
    }
    bList.push(t);
  }

  const now = new Date();
  availableYears.add(now.getFullYear());

  // Compute current active streak (consecutive local days ending today or yesterday)
  let currentStreak = 0;
  let longestStreak = 0;
  const sortedActiveDays = [...dailyMap.keys()].sort();
  let run = 0;
  let prevDate = null;
  for (const dayStr of sortedActiveDays) {
    const cur = new Date(`${dayStr}T00:00:00`);
    if (prevDate && Math.round((cur - prevDate) / 86400000) === 1) {
      run++;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
    prevDate = cur;
  }
  // Check current streak backward from today (or yesterday if nothing yet today)
  const checkCursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!dailyMap.has(toLocalDateKey(checkCursor))) {
    checkCursor.setDate(checkCursor.getDate() - 1);
  }
  while (dailyMap.has(toLocalDateKey(checkCursor))) {
    currentStreak++;
    checkCursor.setDate(checkCursor.getDate() - 1);
  }

  // Build continuous buckets for chart
  const defaultCounts = { day: 30, week: 16, month: 12, year: 5 };
  const bucketKeys = generateContinuousBucketKeys(
    granularity,
    now,
    defaultCounts[granularity],
    [...bucketTurnsMap.keys()]
  );

  // Also include selectedBucket if it lies outside the default window
  if (selectedBucket && !bucketKeys.includes(selectedBucket)) {
    bucketKeys.push(selectedBucket);
    bucketKeys.sort();
  }

  const series = bucketKeys.map((key) => {
    const list = bucketTurnsMap.get(key) || [];
    const m = buildMetricsFromTurns(list, pricing);
    return {
      key,
      label: formatBucketLabel(key, granularity),
      turns: m.turns,
      sessions: m.sessions,
      inputTokens: m.inputTokens,
      cacheReadTokens: m.cacheReadTokens,
      outputTokens: m.outputTokens,
      totalTokens: m.totalTokens,
      totalCostUsd: m.totalCostUsd,
      cacheSavingsUsd: m.cacheSavingsUsd,
      cacheHitRate: m.cacheHitRate,
      estTtftSec: m.estTtftSec,
      p50LatencySec: m.p50LatencySec,
      weightedSpeedTps: m.weightedSpeedTps,
    };
  });

  // Determine summary scope: either selectedBucket (or day click from heatmap), or all turns in the displayed window, or all-time
  let scopedTurns = turns;
  let scopeLabel = '全部历史';
  if (selectedBucket) {
    // Support drilling into a specific day even if current granularity is week/month/year
    if (/^\d{4}-\d{2}-\d{2}$/.test(selectedBucket) && granularity !== 'day') {
      scopedTurns = turns.filter((t) => toLocalDateKey(new Date(t.tsMs)) === selectedBucket);
      scopeLabel = `单日 ${selectedBucket}`;
    } else {
      scopedTurns = bucketTurnsMap.get(selectedBucket) || [];
      scopeLabel = selectedBucket;
    }
  } else {
    // Default overview: show full history summary + quick comparison for Today / This Week / This Month
    scopedTurns = turns;
    scopeLabel = '全部统计周期';
  }

  const summary = buildMetricsFromTurns(scopedTurns, pricing);

  // Quick period pills: Today, This Week, This Month, This Year
  const todayKey = toLocalDateKey(now);
  const thisWeekKey = toLocalWeekKey(now);
  const thisMonthKey = toLocalMonthKey(now);
  const thisYearKey = toLocalYearKey(now);

  const quickPeriods = {
    today: buildMetricsFromTurns(turns.filter((t) => toLocalDateKey(new Date(t.tsMs)) === todayKey), pricing),
    week: buildMetricsFromTurns(turns.filter((t) => toLocalWeekKey(new Date(t.tsMs)) === thisWeekKey), pricing),
    month: buildMetricsFromTurns(turns.filter((t) => toLocalMonthKey(new Date(t.tsMs)) === thisMonthKey), pricing),
    year: buildMetricsFromTurns(turns.filter((t) => toLocalYearKey(new Date(t.tsMs)) === thisYearKey), pricing),
  };

  // Strip heavy byModel inside quickPeriods to keep payload compact
  for (const k of Object.keys(quickPeriods)) {
    delete quickPeriods[k].byModel;
  }

  const heatmap = buildHeatmapDays(dailyMap, heatmapYear);

  return {
    ok: true,
    generatedAt: now.toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
    granularity,
    selectedBucket,
    scopeLabel,
    streak: { current: currentStreak, longest: longestStreak },
    availableYears: [...availableYears].sort((a, b) => b - a),
    heatmapYear,
    pricing,
    seenModels: [...allSeenModels].sort(),
    summary,
    quickPeriods,
    series,
    heatmap,
  };
}
