import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getCodexExcerpt,
  getCodexOverview,
  loadClaudeSessions,
  searchCodex,
} from './external-store.mjs';

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

// Cache parsed session index keyed by filePath -> { mtimeMs, size, session }
const sessionCache = new Map();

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

function cleanUserText(content) {
  if (!content) return '';
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const body = match ? match[1] : content;
  return body.trim();
}

function extractToolMeta(tc) {
  const name = tc?.name || 'tool';
  const args = tc?.args || {};
  const files = [];
  for (const k of ['Path', 'path', 'FilePath', 'file_path', 'TargetFile', 'AbsolutePath', 'SearchPath']) {
    if (args[k]) {
      const p = stripJsonQuotes(args[k]);
      if (p && p.startsWith('/')) files.push(p);
    }
  }
  const cmd = args.CommandLine || args.command || args.query || '';
  const cleanCmd = cmd ? stripJsonQuotes(cmd).replace(/\s+/g, ' ').trim() : '';
  return { name, files, command: cleanCmd };
}

let titleCache = { map: new Map(), fetchedAt: 0, inflight: null };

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
    const timer = setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/ListConversations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        body: JSON.stringify({ pageSize: 100, includeArchived: true }),
        signal: controller.signal,
      });
      if (!res.ok) return titleCache.map;
      const data = await res.json();
      const map = new Map();
      for (const c of data.conversations || []) {
        map.set(c.id, {
          title: c.annotations?.title || c.state?.summary || '',
          updateTime: c.state?.updateTime || '',
          runState: c.state?.runState || '',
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

function parseSessionFile(filePath, id, mtimeMs) {
  const stat = fs.statSync(filePath);
  const cached = sessionCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.session;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const entries = [];
  const fileSet = new Set();
  const pendingTools = [];
  let firstUserPrompt = '';
  let model = '';
  let turns = 0;
  let totalTokens = 0;
  let lastTimestamp = new Date(mtimeMs).toISOString();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let s;
    try {
      s = JSON.parse(line);
    } catch {
      continue;
    }
    const stepIndex = s.step_index ?? i;
    const ts = s.created_at || lastTimestamp;
    if (s.created_at) lastTimestamp = s.created_at;

    if (s.type === 'USER_INPUT') {
      const text = cleanUserText(s.content || '');
      if (!text) continue;
      if (!firstUserPrompt) firstUserPrompt = text.replace(/\s+/g, ' ').slice(0, 120);
      entries.push({
        stepIndex,
        role: 'user',
        timestamp: ts,
        text,
        files: [],
        toolName: null,
      });
    } else if (s.type === 'PLANNER_RESPONSE') {
      turns++;
      if (s.model) model = s.model;
      totalTokens += (s.input_tokens || 0) + (s.cache_read_tokens || 0) + (s.output_tokens || 0);

      const content = (s.content || '').trim();
      const callFiles = [];
      const callSummaries = [];

      if (Array.isArray(s.tool_calls)) {
        for (const tc of s.tool_calls) {
          const meta = extractToolMeta(tc);
          pendingTools.push(meta);
          for (const f of meta.files) {
            fileSet.add(f);
            callFiles.push(f);
          }
          if (meta.command) {
            callSummaries.push(`${meta.name}: ${meta.command}`);
          } else if (meta.files.length) {
            callSummaries.push(`${meta.name}: ${meta.files.join(', ')}`);
          } else {
            callSummaries.push(meta.name);
          }
        }
      }

      if (content) {
        entries.push({
          stepIndex,
          role: 'assistant',
          timestamp: ts,
          text: content,
          files: [...new Set(callFiles)],
          toolName: null,
        });
      }
      if (callSummaries.length) {
        entries.push({
          stepIndex,
          role: 'tool',
          timestamp: ts,
          text: callSummaries.join('\n'),
          files: [...new Set(callFiles)],
          toolName: s.tool_calls[0]?.name || 'tool',
        });
      }
    } else if (s.type === 'CHECKPOINT') {
      const text = (s.content || '').trim();
      if (text) {
        entries.push({
          stepIndex,
          role: 'checkpoint',
          timestamp: ts,
          text,
          files: [],
          toolName: null,
        });
      }
    } else if (s.type === 'GENERIC') {
      const matched = pendingTools.length ? pendingTools.shift() : null;
      const text = (s.content || s.error || '').trim();
      if (text) {
        // Store up to 6000 chars per tool output for fast memory-bounded full-text indexing
        entries.push({
          stepIndex,
          role: 'tool',
          timestamp: ts,
          text: text.length > 6000 ? text.slice(0, 6000) : text,
          files: matched?.files || [],
          toolName: matched?.name || 'tool_output',
        });
      }
    }
  }

  const session = {
    id,
    filePath,
    mtimeMs: stat.mtimeMs,
    fallbackTitle: firstUserPrompt || `Session ${id.slice(0, 8)}`,
    model: model || 'unknown',
    turns,
    totalTokens,
    updatedAt: lastTimestamp,
    touchedFiles: [...fileSet],
    entries,
  };

  sessionCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, session });
  return session;
}

async function loadAllSessions() {
  const titleMap = await fetchConversationTitles();
  const discovered = new Map();

  for (const brainRoot of BRAIN_DIRS) {
    if (!fs.existsSync(brainRoot)) continue;
    let dirs = [];
    try {
      dirs = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const id = d.name;
      const logDir = path.join(brainRoot, id, '.system_generated', 'logs');
      const compact = path.join(logDir, 'transcript.jsonl');
      const full = path.join(logDir, 'transcript_full.jsonl');
      const target = fs.existsSync(compact) ? compact : fs.existsSync(full) ? full : null;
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

  const sessions = [];
  for (const item of discovered.values()) {
    try {
      const s = parseSessionFile(item.filePath, item.id, item.mtimeMs);
      const tInfo = titleMap.get(item.id);
      sessions.push({
        ...s,
        source: 'antigravity',
        title: (tInfo && tInfo.title) || s.fallbackTitle,
        updatedAt: (tInfo && tInfo.updateTime) || s.updatedAt,
        runState: (tInfo && tInfo.runState) || '',
      });
    } catch {}
  }

  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sessions;
}

function buildSnippet(text, terms, maxLen = 320) {
  const clean = text.replace(/\r/g, '');
  if (!terms.length) return clean.slice(0, maxLen) + (clean.length > maxLen ? '…' : '');
  const lower = clean.toLowerCase();
  let firstPos = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (firstPos === -1 || idx < firstPos)) {
      firstPos = idx;
    }
  }
  if (firstPos === -1) return clean.slice(0, maxLen) + (clean.length > maxLen ? '…' : '');
  const start = Math.max(0, firstPos - 90);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return prefix + clean.slice(start, end) + suffix;
}

function roleMatches(entryRole, filter) {
  if (!filter || filter === 'all') return true;
  if (filter === 'decisions') return entryRole === 'user' || entryRole === 'assistant' || entryRole === 'checkpoint';
  if (filter === 'user') return entryRole === 'user';
  if (filter === 'assistant') return entryRole === 'assistant' || entryRole === 'checkpoint';
  if (filter === 'tools') return entryRole === 'tool';
  return true;
}

export async function searchSessions(options = {}) {
  const query = String(options.query || '').trim();
  const role = String(options.role || 'all');
  const source = String(options.source || 'all'); // 'all' | 'antigravity' | 'codex' | 'claude'
  const days = Number(options.days || 0); // 0 = all time
  const limit = Math.min(50, Math.max(5, Number(options.limit || 25)));

  const nowMs = Date.now();
  const cutoffMs = days > 0 ? nowMs - days * 86400_000 : 0;

  const agSessions = await loadAllSessions();
  const claudeSessions = loadClaudeSessions();
  const codexOverview = getCodexOverview(cutoffMs, 20);

  const sourceCounts = {
    antigravity: agSessions.length,
    codex: codexOverview.totalSessions,
    claude: claudeSessions.length,
  };
  const totalSessions = sourceCounts.antigravity + sourceCounts.codex + sourceCounts.claude;

  const includeAg = source === 'all' || source === 'antigravity';
  const includeClaude = source === 'all' || source === 'claude';
  const includeCodex = source === 'all' || source === 'codex';

  const memSessions = [
    ...(includeAg ? agSessions : []),
    ...(includeClaude ? claudeSessions : []),
  ];
  const filteredMem = cutoffMs > 0 ? memSessions.filter((s) => s.mtimeMs >= cutoffMs) : memSessions;

  // Hot files across selected sources
  const fileCounts = new Map();
  for (const s of filteredMem) {
    for (const f of s.touchedFiles) {
      fileCounts.set(f, (fileCounts.get(f) || 0) + 1);
    }
  }
  if (includeCodex && codexOverview.fileCounts) {
    for (const [f, c] of codexOverview.fileCounts.entries()) {
      fileCounts.set(f, (fileCounts.get(f) || 0) + c);
    }
  }
  const hotFiles = [...fileCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([filePath, count]) => ({
      path: filePath,
      name: path.basename(filePath),
      sessionCount: count,
    }));

  const mergedRecent = [
    ...filteredMem.map((s) => ({
      id: s.id,
      source: s.source || 'antigravity',
      title: s.title,
      model: s.model,
      turns: s.turns,
      mtimeMs: s.mtimeMs,
      updatedAt: s.updatedAt,
      touchedFilesCount: s.touchedFiles.length,
      touchedFiles: s.touchedFiles.slice(0, 6),
      entryCount: s.entries.length,
    })),
    ...(includeCodex ? codexOverview.recentSessions : []),
  ]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 20)
    .map(({ mtimeMs, ...rest }) => rest);

  if (!query) {
    return {
      ok: true,
      query: '',
      role,
      source,
      days,
      totalSessions,
      sourceCounts,
      matchedCount: 0,
      results: [],
      recentSessions: mergedRecent,
      hotFiles,
    };
  }

  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const fullPhrase = query.toLowerCase();

  const results = [];

  if (role === 'files') {
    for (const s of filteredMem) {
      const matchedFiles = s.touchedFiles.filter((f) => {
        const low = f.toLowerCase();
        return terms.every((t) => low.includes(t));
      });
      if (!matchedFiles.length) continue;
      const matchedFileSet = new Set(matchedFiles);
      const firstEntry = s.entries.find((e) => e.files.some((f) => matchedFileSet.has(f))) || s.entries[0];
      results.push({
        score: matchedFiles.length * 10 + s.mtimeMs / 1e13,
        conversationId: s.id,
        source: s.source || 'antigravity',
        sessionTitle: s.title,
        model: s.model,
        stepIndex: firstEntry ? firstEntry.stepIndex : 0,
        role: 'files',
        toolName: null,
        timestamp: s.updatedAt,
        snippet: `该会话涉及 ${matchedFiles.length} 个匹配文件：\n${matchedFiles.slice(0, 8).join('\n')}`,
        files: matchedFiles.slice(0, 8),
      });
    }
  } else {
    for (const s of filteredMem) {
      const titleLow = s.title.toLowerCase();
      const titleHit = terms.every((t) => titleLow.includes(t));
      let perSessionAdded = 0;

      for (const e of s.entries) {
        if (!roleMatches(e.role, role)) continue;
        const textLow = e.text.toLowerCase();
        const filesLow = e.files.join(' ').toLowerCase();
        const haystack = `${textLow}\n${filesLow}`;
        if (!terms.every((t) => haystack.includes(t))) continue;

        let score = 0;
        if (textLow.includes(fullPhrase)) score += 18;
        for (const t of terms) {
          let idx = -1;
          let hits = 0;
          while ((idx = textLow.indexOf(t, idx + 1)) !== -1 && hits < 5) hits++;
          score += hits * 3;
        }
        if (titleHit) score += 12;
        if (e.role === 'checkpoint') score += 14;
        else if (e.role === 'assistant') score += 10;
        else if (e.role === 'user') score += 9;
        else score += 3;

        const ageDays = Math.max(0, (nowMs - s.mtimeMs) / 86400_000);
        score += Math.max(0, 5 - ageDays * 0.15);

        results.push({
          score,
          conversationId: s.id,
          source: s.source || 'antigravity',
          sessionTitle: s.title,
          model: s.model,
          stepIndex: e.stepIndex,
          role: e.role,
          toolName: e.toolName,
          timestamp: e.timestamp,
          snippet: buildSnippet(e.text, terms, 320),
          files: e.files.slice(0, 6),
        });
        perSessionAdded++;
        if (perSessionAdded >= 4) break;
      }

      if (titleHit && perSessionAdded === 0 && s.entries.length > 0) {
        const rep =
          s.entries.find((e) => e.role === 'checkpoint') ||
          s.entries.find((e) => e.role === 'assistant') ||
          s.entries[0];
        results.push({
          score: 16,
          conversationId: s.id,
          source: s.source || 'antigravity',
          sessionTitle: s.title,
          model: s.model,
          stepIndex: rep.stepIndex,
          role: rep.role,
          toolName: rep.toolName,
          timestamp: s.updatedAt,
          snippet: buildSnippet(rep.text, terms, 320),
          files: s.touchedFiles.slice(0, 6),
        });
      }
    }
  }

  if (includeCodex) {
    const codexHits = searchCodex({ query, role, cutoffMs, nowMs, limit });
    results.push(...codexHits);
  }

  results.sort((a, b) => b.score - a.score);
  const top = results.slice(0, limit).map(({ score, ...rest }) => rest);

  return {
    ok: true,
    query,
    role,
    source,
    days,
    totalSessions,
    sourceCounts,
    matchedCount: results.length,
    results: top,
    recentSessions: mergedRecent.slice(0, 10),
    hotFiles,
  };
}

export async function getSessionExcerpt(conversationId, stepIndex = null, radius = 3) {
  if (conversationId.startsWith('codex:')) {
    return getCodexExcerpt(conversationId, stepIndex, radius);
  }

  let s = null;
  if (conversationId.startsWith('claude:')) {
    const claudeSessions = loadClaudeSessions();
    s = claudeSessions.find((x) => x.id === conversationId);
  } else {
    const sessions = await loadAllSessions();
    s = sessions.find((x) => x.id === conversationId);
  }

  if (!s) {
    return { ok: false, error: `Conversation ${conversationId} not found.` };
  }

  let selected;
  if (typeof stepIndex === 'number' && Number.isFinite(stepIndex)) {
    let center = s.entries.findIndex((e) => e.stepIndex >= stepIndex);
    if (center === -1) center = s.entries.length - 1;
    const start = Math.max(0, center - radius);
    const end = Math.min(s.entries.length, center + radius + 1);
    selected = s.entries.slice(start, end);
  } else {
    const important = s.entries.filter((e) => e.role === 'checkpoint' || e.role === 'user' || e.role === 'assistant');
    selected = important.length > 16 ? [...important.slice(0, 4), ...important.slice(-12)] : important;
  }

  const formattedEntries = selected.map((e) => ({
    stepIndex: e.stepIndex,
    role: e.role,
    toolName: e.toolName,
    timestamp: e.timestamp,
    text: e.text.length > 2400 ? `${e.text.slice(0, 2400)}\n…(已截断，原长 ${e.text.length} 字符)` : e.text,
    files: e.files.slice(0, 6),
  }));

  const srcTag = s.source === 'claude' ? '[Claude] ' : '';
  const mdLines = [
    `### ${srcTag}历史会话记忆：${s.title}`,
    `- Session ID: \`${s.id}\` | Model: \`${s.model}\` | Updated: ${s.updatedAt}`,
    s.cwd ? `- 工作目录: \`${s.cwd}\`` : '',
    s.touchedFiles.length ? `- 涉及文件: ${s.touchedFiles.slice(0, 8).map((f) => `\`${f}\``).join(', ')}` : '',
    '',
  ].filter(Boolean);

  for (const e of formattedEntries) {
    const roleTag =
      e.role === 'user'
        ? '用户'
        : e.role === 'assistant'
        ? 'AI 回复'
        : e.role === 'checkpoint'
        ? '压缩摘要'
        : `工具 (${e.toolName || 'tool'})`;
    mdLines.push(`**[Step #${e.stepIndex} · ${roleTag}]**\n${e.text}\n`);
  }

  return {
    ok: true,
    conversationId: s.id,
    source: s.source || 'antigravity',
    sessionTitle: s.title,
    model: s.model,
    updatedAt: s.updatedAt,
    touchedFiles: s.touchedFiles.slice(0, 15),
    entries: formattedEntries,
    markdown: mdLines.join('\n'),
  };
}
