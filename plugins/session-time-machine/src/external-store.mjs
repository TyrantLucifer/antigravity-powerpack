import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const HOME = os.homedir();
const CODEX_STATE_DB = path.join(HOME, '.codex', 'state_5.sqlite');
const CODEX_HISTORY_DB = path.join(HOME, '.codex', 'thread_history_1.sqlite');
const CLAUDE_PROJECTS_DIR = path.join(HOME, '.claude', 'projects');

const CACHE_DIR = path.join(HOME, '.gemini', 'antigravity', 'plugin_data', 'session-time-machine');
const CODEX_CACHE_DB = path.join(CACHE_DIR, 'codex-index-v1.db');
const SCHEMA_VERSION = '1';

const claudeCache = new Map();
let indexDb = null;
let lastSyncCheckMs = 0;

function extractFilePathsFromText(text) {
  if (!text) return [];
  const matches = text.match(/\/(?:Users|opt|etc|var|tmp|home)\/[^\s"'`<>|;,)\]]+/g) || [];
  const out = [];
  const seen = new Set();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,:;!?]+$/, '');
    if (cleaned.length > 6 && cleaned.length < 260 && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= 12) break;
    }
  }
  return out;
}

function cleanNoisePrefix(text) {
  if (!text) return '';
  let t = text.trim();
  // Strip common Codex/Claude IDE environment wrapper blocks if there's an actual user prompt after them
  const reqIdx = t.indexOf('## My request for Codex:');
  if (reqIdx !== -1) {
    t = t.slice(reqIdx + '## My request for Codex:'.length).trim();
  }
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  t = t.replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '').trim();
  return t;
}

function parseCodexItem(itemType, itemJson, stepIndex, createdAtMs) {
  let obj;
  try {
    obj = JSON.parse(itemJson);
  } catch {
    return null;
  }
  const type = itemType || obj.type || '';
  const ts = createdAtMs ? new Date(Number(createdAtMs)).toISOString() : '';

  if (type === 'userMessage') {
    const parts = [];
    if (Array.isArray(obj.content)) {
      for (const c of obj.content) {
        if (c && typeof c.text === 'string' && c.text.trim()) {
          parts.push(c.text);
        }
      }
    } else if (typeof obj.text === 'string') {
      parts.push(obj.text);
    }
    const text = cleanNoisePrefix(parts.join('\n'));
    if (!text) return null;
    return {
      stepIndex,
      role: 'user',
      toolName: null,
      timestamp: ts,
      text: text.slice(0, 3200),
      files: extractFilePathsFromText(text).slice(0, 6),
    };
  }

  if (type === 'agentMessage') {
    const text = String(obj.text || '').trim();
    if (!text) return null;
    return {
      stepIndex,
      role: 'assistant',
      toolName: null,
      timestamp: ts,
      text: text.slice(0, 3200),
      files: extractFilePathsFromText(text).slice(0, 6),
    };
  }

  if (type === 'plan') {
    const text = String(obj.text || '').trim();
    if (!text) return null;
    return {
      stepIndex,
      role: 'checkpoint',
      toolName: 'plan',
      timestamp: ts,
      text: text.slice(0, 3200),
      files: extractFilePathsFromText(text).slice(0, 6),
    };
  }

  if (type === 'fileChange') {
    const changes = Array.isArray(obj.changes) ? obj.changes : [];
    const files = [];
    const summaries = [];
    for (const ch of changes) {
      if (ch?.path) {
        files.push(ch.path);
        const kind = ch.kind?.type || 'edit';
        summaries.push(`${kind}: ${ch.path}`);
      }
    }
    if (!files.length) return null;
    const diffSnippet = changes[0]?.diff ? `\n${String(changes[0].diff).slice(0, 360)}` : '';
    return {
      stepIndex,
      role: 'tool',
      toolName: 'fileChange',
      timestamp: ts,
      text: (`fileChange:\n${summaries.join('\n')}${diffSnippet}`).slice(0, 900),
      files: [...new Set(files)].slice(0, 12),
    };
  }

  if (type === 'commandExecution') {
    const cmd = String(obj.command || '').trim();
    if (!cmd) return null;
    const out = String(obj.aggregatedOutput || obj.output || '').trim();
    const text = out ? `$ ${cmd}\n${out.slice(0, 420)}` : `$ ${cmd}`;
    return {
      stepIndex,
      role: 'tool',
      toolName: 'command',
      timestamp: ts,
      text: text.slice(0, 800),
      files: extractFilePathsFromText(cmd).slice(0, 8),
    };
  }

  if (type === 'mcpToolCall') {
    const server = obj.server || 'mcp';
    const tool = obj.tool || 'call';
    const argsStr = obj.arguments ? JSON.stringify(obj.arguments) : '';
    const files = extractFilePathsFromText(argsStr);
    const text = `${server}.${tool}(${argsStr.slice(0, 450)})`;
    return {
      stepIndex,
      role: 'tool',
      toolName: `${server}:${tool}`,
      timestamp: ts,
      text: text.slice(0, 700),
      files: files.slice(0, 6),
    };
  }

  return null;
}

function getIndexDb() {
  if (indexDb) return indexDb;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const db = new DatabaseSync(CODEX_CACHE_DB);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      model TEXT NOT NULL,
      cwd TEXT NOT NULL,
      turns INTEGER NOT NULL DEFAULT 0,
      mtime_ms INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      touched_files TEXT NOT NULL DEFAULT '[]',
      entry_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_mtime ON sessions(mtime_ms DESC);
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
      step_index INTEGER NOT NULL,
      role TEXT NOT NULL,
      tool_name TEXT,
      timestamp TEXT NOT NULL,
      text TEXT NOT NULL,
      files TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_entries_thread ON entries(thread_id, step_index);
    CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
      text,
      files,
      content='entries',
      content_rowid='id',
      tokenize='trigram'
    );
  `);

  const ver = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  if (!ver || ver.value !== SCHEMA_VERSION) {
    db.exec(`
      DELETE FROM entries;
      DELETE FROM sessions;
      INSERT INTO entries_fts(entries_fts) VALUES('rebuild');
    `);
    db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)").run(SCHEMA_VERSION);
    db.prepare("DELETE FROM meta WHERE key IN ('state_mtime', 'history_mtime')").run();
  }
  indexDb = db;
  return db;
}

export function syncCodexIndex(force = false) {
  if (!fs.existsSync(CODEX_STATE_DB) || !fs.existsSync(CODEX_HISTORY_DB)) {
    return { available: false, indexedSessions: 0 };
  }
  const now = Date.now();
  if (!force && now - lastSyncCheckMs < 15_000 && indexDb) {
    return { available: true, skipped: true };
  }
  lastSyncCheckMs = now;

  const db = getIndexDb();
  const stateStat = fs.statSync(CODEX_STATE_DB);
  const histStat = fs.statSync(CODEX_HISTORY_DB);
  const stateSig = `${stateStat.mtimeMs}:${stateStat.size}`;
  const histSig = `${histStat.mtimeMs}:${histStat.size}`;

  const prevState = db.prepare("SELECT value FROM meta WHERE key = 'state_mtime'").get()?.value;
  const prevHist = db.prepare("SELECT value FROM meta WHERE key = 'history_mtime'").get()?.value;

  if (!force && prevState === stateSig && prevHist === histSig) {
    return { available: true, skipped: true };
  }

  let stateDb = null;
  let histDb = null;
  try {
    stateDb = new DatabaseSync(`file:${CODEX_STATE_DB}?mode=ro&immutable=1`, { open: true, readOnly: true });
    histDb = new DatabaseSync(`file:${CODEX_HISTORY_DB}?mode=ro&immutable=1`, { open: true, readOnly: true });

    const threadRows = stateDb
      .prepare(
        `SELECT id, title, first_user_message, model, cwd, created_at, updated_at, updated_at_ms
         FROM threads`
      )
      .all();

    const threadMetaMap = new Map();
    for (const r of threadRows) {
      const mtimeMs = r.updated_at_ms
        ? Number(r.updated_at_ms)
        : r.updated_at
        ? Number(r.updated_at) * 1000
        : r.created_at
        ? Number(r.created_at) * 1000
        : Date.now();
      const rawTitle = (r.title || r.first_user_message || '').trim();
      const cleanTitle = cleanNoisePrefix(rawTitle).replace(/\s+/g, ' ').slice(0, 140) || `Codex ${r.id.slice(0, 8)}`;
      threadMetaMap.set(r.id, {
        id: r.id,
        title: cleanTitle,
        model: r.model || 'codex',
        cwd: r.cwd || '',
        mtimeMs,
        updatedAt: new Date(mtimeMs).toISOString(),
      });
    }

    // Existing indexed sessions
    const existingMap = new Map();
    for (const r of db.prepare('SELECT id, mtime_ms FROM sessions').all()) {
      existingMap.set(r.id, Number(r.mtime_ms));
    }

    // Find all distinct threads in thread_history_1.sqlite with their latest timestamp
    const histThreads = histDb
      .prepare(
        `SELECT thread_id, MAX(created_at_ms) AS max_ts, COUNT(*) AS cnt
         FROM thread_items
         GROUP BY thread_id`
      )
      .all();

    const toSync = [];
    for (const ht of histThreads) {
      const meta = threadMetaMap.get(ht.thread_id);
      const mtimeMs = Math.max(meta?.mtimeMs || 0, Number(ht.max_ts || 0)) || Date.now();
      const prevMtime = existingMap.get(ht.thread_id);
      if (prevMtime === undefined || prevMtime < mtimeMs) {
        toSync.push({
          id: ht.thread_id,
          meta: meta || {
            id: ht.thread_id,
            title: `Codex ${ht.thread_id.slice(0, 8)}`,
            model: 'codex',
            cwd: '',
            mtimeMs,
            updatedAt: new Date(mtimeMs).toISOString(),
          },
          mtimeMs,
        });
      }
    }

    if (toSync.length > 0) {
      const selectItems = histDb.prepare(
        `SELECT rollout_ordinal, created_at_ms, item_type, item_json
         FROM thread_items
         WHERE thread_id = ?
           AND item_type IN ('userMessage', 'agentMessage', 'plan', 'fileChange', 'commandExecution', 'mcpToolCall')
         ORDER BY rollout_ordinal ASC`
      );

      const delEntries = db.prepare('DELETE FROM entries WHERE thread_id = ?');
      const insEntry = db.prepare(
        'INSERT INTO entries(thread_id, step_index, role, tool_name, timestamp, text, files) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const upsertSession = db.prepare(
        `INSERT OR REPLACE INTO sessions(id, title, model, cwd, turns, mtime_ms, updated_at, touched_files, entry_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      db.exec('BEGIN');
      try {
        for (const t of toSync) {
          delEntries.run(t.id);
          const rows = selectItems.all(t.id);
          const fileSet = new Set();
          let turns = 0;
          let count = 0;
          let firstUserText = '';

          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const parsed = parseCodexItem(r.item_type, r.item_json, r.rollout_ordinal ?? i, r.created_at_ms);
            if (!parsed) continue;
            if (parsed.role === 'user' && !firstUserText) {
              firstUserText = parsed.text.replace(/\s+/g, ' ').slice(0, 120);
            }
            if (parsed.role === 'assistant') turns++;
            for (const f of parsed.files) fileSet.add(f);
            insEntry.run(
              t.id,
              parsed.stepIndex,
              parsed.role,
              parsed.toolName,
              parsed.timestamp || t.meta.updatedAt,
              parsed.text,
              parsed.files.join('\n')
            );
            count++;
          }

          if (count > 0) {
            const finalTitle =
              t.meta.title && !t.meta.title.startsWith('Codex ') ? t.meta.title : firstUserText || t.meta.title;
            upsertSession.run(
              t.id,
              finalTitle,
              t.meta.model,
              t.meta.cwd,
              turns,
              t.mtimeMs,
              new Date(t.mtimeMs).toISOString(),
              JSON.stringify([...fileSet].slice(0, 40)),
              count
            );
          }
        }
        // Rebuild trigram FTS index once cleanly for the whole batch
        db.exec("INSERT INTO entries_fts(entries_fts) VALUES('rebuild')");
        db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('state_mtime', ?)").run(stateSig);
        db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('history_mtime', ?)").run(histSig);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } else {
      db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('state_mtime', ?)").run(stateSig);
      db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('history_mtime', ?)").run(histSig);
    }

    const total = db.prepare('SELECT COUNT(*) AS c FROM sessions').get()?.c || 0;
    return { available: true, synced: toSync.length, totalSessions: total };
  } catch (err) {
    return { available: false, error: String(err?.message || err) };
  } finally {
    try { stateDb?.close(); } catch {}
    try { histDb?.close(); } catch {}
  }
}

export function getCodexOverview(cutoffMs = 0, recentLimit = 20) {
  syncCodexIndex();
  if (!indexDb) {
    return { totalSessions: 0, recentSessions: [], hotFiles: [] };
  }
  const db = indexDb;
  const totalSessions = db.prepare('SELECT COUNT(*) AS c FROM sessions').get()?.c || 0;
  const recentRows =
    cutoffMs > 0
      ? db.prepare('SELECT * FROM sessions WHERE mtime_ms >= ? ORDER BY mtime_ms DESC LIMIT ?').all(cutoffMs, recentLimit)
      : db.prepare('SELECT * FROM sessions ORDER BY mtime_ms DESC LIMIT ?').all(recentLimit);

  const recentSessions = recentRows.map((s) => {
    let files = [];
    try { files = JSON.parse(s.touched_files || '[]'); } catch {}
    return {
      id: `codex:${s.id}`,
      source: 'codex',
      title: s.title,
      model: s.model,
      cwd: s.cwd,
      turns: s.turns,
      mtimeMs: Number(s.mtime_ms),
      updatedAt: s.updated_at,
      touchedFilesCount: files.length,
      touchedFiles: files.slice(0, 6),
      entryCount: s.entry_count,
    };
  });

  // Sample hot files from recent 200 Codex sessions (fast)
  const sampleRows =
    cutoffMs > 0
      ? db.prepare('SELECT touched_files FROM sessions WHERE mtime_ms >= ? ORDER BY mtime_ms DESC LIMIT 200').all(cutoffMs)
      : db.prepare('SELECT touched_files FROM sessions ORDER BY mtime_ms DESC LIMIT 200').all();
  const fileCounts = new Map();
  for (const r of sampleRows) {
    let files = [];
    try { files = JSON.parse(r.touched_files || '[]'); } catch {}
    for (const f of files) {
      fileCounts.set(f, (fileCounts.get(f) || 0) + 1);
    }
  }

  return { totalSessions, recentSessions, fileCounts };
}

function roleSqlClause(role) {
  if (!role || role === 'all') return '';
  if (role === 'decisions') return "AND e.role IN ('user', 'assistant', 'checkpoint')";
  if (role === 'user') return "AND e.role = 'user'";
  if (role === 'assistant') return "AND e.role IN ('assistant', 'checkpoint')";
  if (role === 'tools') return "AND e.role = 'tool'";
  return '';
}

function buildSnippet(text, terms, maxLen = 320) {
  const clean = String(text || '').replace(/\r/g, '');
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
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
}

export function searchCodex({ query, role, cutoffMs, nowMs, limit = 25 }) {
  syncCodexIndex();
  if (!indexDb || !query) return [];
  const db = indexDb;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fullPhrase = query.toLowerCase();
  const results = [];

  if (role === 'files') {
    const rows =
      cutoffMs > 0
        ? db.prepare('SELECT * FROM sessions WHERE mtime_ms >= ? ORDER BY mtime_ms DESC').all(cutoffMs)
        : db.prepare('SELECT * FROM sessions ORDER BY mtime_ms DESC').all();
    for (const s of rows) {
      let files = [];
      try { files = JSON.parse(s.touched_files || '[]'); } catch {}
      const matchedFiles = files.filter((f) => {
        const low = f.toLowerCase();
        return terms.every((t) => low.includes(t));
      });
      if (!matchedFiles.length) continue;
      results.push({
        score: matchedFiles.length * 10 + Number(s.mtime_ms) / 1e13,
        conversationId: `codex:${s.id}`,
        source: 'codex',
        sessionTitle: s.title,
        model: s.model,
        stepIndex: 0,
        role: 'files',
        toolName: null,
        timestamp: s.updated_at,
        snippet: `该 Codex 会话涉及 ${matchedFiles.length} 个匹配文件：\n${matchedFiles.slice(0, 8).join('\n')}`,
        files: matchedFiles.slice(0, 8),
      });
    }
    return results;
  }

  const ftsTerms = terms.filter((t) => t.length >= 3);
  const shortTerms = terms.filter((t) => t.length < 3);
  const roleClause = roleSqlClause(role);
  const timeClause = cutoffMs > 0 ? 'AND s.mtime_ms >= ?' : '';

  let candidates = [];
  if (ftsTerms.length > 0) {
    const ftsQuery = ftsTerms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' ');
    const sql = `
      SELECT e.thread_id, e.step_index, e.role, e.tool_name, e.timestamp, e.text, e.files,
             s.title, s.model, s.mtime_ms, s.updated_at
      FROM entries_fts f
      JOIN entries e ON e.id = f.rowid
      JOIN sessions s ON s.id = e.thread_id
      WHERE entries_fts MATCH ?
        ${roleClause}
        ${timeClause}
      ORDER BY s.mtime_ms DESC
      LIMIT 400
    `;
    try {
      candidates = cutoffMs > 0 ? db.prepare(sql).all(ftsQuery, cutoffMs) : db.prepare(sql).all(ftsQuery);
    } catch {
      candidates = [];
    }
  } else {
    // All terms are 1-2 chars: fast LIKE scan on compact table
    const likeClauses = shortTerms.map(() => "(LOWER(e.text) LIKE ? OR LOWER(e.files) LIKE ? OR LOWER(s.title) LIKE ?)").join(' AND ');
    const params = [];
    for (const t of shortTerms) {
      const p = `%${t}%`;
      params.push(p, p, p);
    }
    if (cutoffMs > 0) params.push(cutoffMs);
    const sql = `
      SELECT e.thread_id, e.step_index, e.role, e.tool_name, e.timestamp, e.text, e.files,
             s.title, s.model, s.mtime_ms, s.updated_at
      FROM entries e
      JOIN sessions s ON s.id = e.thread_id
      WHERE ${likeClauses}
        ${roleClause}
        ${timeClause}
      ORDER BY s.mtime_ms DESC
      LIMIT 300
    `;
    candidates = db.prepare(sql).all(...params);
  }

  const perThreadCount = new Map();
  const matchedThreads = new Set();

  for (const row of candidates) {
    const curCount = perThreadCount.get(row.thread_id) || 0;
    if (curCount >= 3) continue;

    const textLow = row.text.toLowerCase();
    const filesLow = (row.files || '').toLowerCase();
    const titleLow = (row.title || '').toLowerCase();
    const haystack = `${textLow}\n${filesLow}\n${titleLow}`;
    if (!terms.every((t) => haystack.includes(t))) continue;

    let score = 0;
    if (textLow.includes(fullPhrase)) score += 18;
    for (const t of terms) {
      let idx = -1;
      let hits = 0;
      while ((idx = textLow.indexOf(t, idx + 1)) !== -1 && hits < 5) hits++;
      score += hits * 3;
    }
    if (terms.every((t) => titleLow.includes(t))) score += 12;
    if (row.role === 'checkpoint') score += 14;
    else if (row.role === 'assistant') score += 10;
    else if (row.role === 'user') score += 9;
    else score += 3;

    const ageDays = Math.max(0, (nowMs - Number(row.mtime_ms)) / 86400_000);
    score += Math.max(0, 5 - ageDays * 0.15);

    const files = row.files ? row.files.split('\n').filter(Boolean).slice(0, 6) : [];
    results.push({
      score,
      conversationId: `codex:${row.thread_id}`,
      source: 'codex',
      sessionTitle: row.title,
      model: row.model,
      stepIndex: row.step_index,
      role: row.role,
      toolName: row.tool_name,
      timestamp: row.timestamp || row.updated_at,
      snippet: buildSnippet(row.text, terms, 320),
      files,
    });
    perThreadCount.set(row.thread_id, curCount + 1);
    matchedThreads.add(row.thread_id);
  }

  // Also check title-only matches across sessions (1048 rows -> <2ms)
  const titleSessions =
    cutoffMs > 0
      ? db.prepare('SELECT * FROM sessions WHERE mtime_ms >= ? ORDER BY mtime_ms DESC').all(cutoffMs)
      : db.prepare('SELECT * FROM sessions ORDER BY mtime_ms DESC').all();
  for (const s of titleSessions) {
    if (matchedThreads.has(s.id)) continue;
    const titleLow = s.title.toLowerCase();
    if (!terms.every((t) => titleLow.includes(t))) continue;
    const rep = db
      .prepare(
        `SELECT step_index, role, tool_name, timestamp, text
         FROM entries
         WHERE thread_id = ? AND role IN ('user', 'assistant', 'checkpoint')
         ORDER BY step_index ASC LIMIT 1`
      )
      .get(s.id);
    let files = [];
    try { files = JSON.parse(s.touched_files || '[]'); } catch {}
    results.push({
      score: 16 + Math.max(0, 5 - Math.max(0, (nowMs - Number(s.mtime_ms)) / 86400_000) * 0.15),
      conversationId: `codex:${s.id}`,
      source: 'codex',
      sessionTitle: s.title,
      model: s.model,
      stepIndex: rep?.step_index ?? 0,
      role: rep?.role || 'user',
      toolName: rep?.tool_name || null,
      timestamp: rep?.timestamp || s.updated_at,
      snippet: buildSnippet(rep?.text || s.title, terms, 320),
      files: files.slice(0, 6),
    });
    if (results.length > limit * 4) break;
  }

  return results;
}

export function getCodexExcerpt(rawId, stepIndex = null, radius = 3) {
  syncCodexIndex();
  const threadId = rawId.startsWith('codex:') ? rawId.slice('codex:'.length) : rawId;
  if (!indexDb) {
    return { ok: false, error: `Codex index unavailable for ${threadId}.` };
  }
  const db = indexDb;
  const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(threadId);
  if (!s) {
    return { ok: false, error: `Codex session ${threadId} not found.` };
  }

  const allEntries = db
    .prepare('SELECT step_index, role, tool_name, timestamp, text, files FROM entries WHERE thread_id = ? ORDER BY step_index ASC')
    .all(threadId);

  let selected;
  if (typeof stepIndex === 'number' && Number.isFinite(stepIndex)) {
    let center = allEntries.findIndex((e) => e.step_index >= stepIndex);
    if (center === -1) center = Math.max(0, allEntries.length - 1);
    const start = Math.max(0, center - radius);
    const end = Math.min(allEntries.length, center + radius + 1);
    selected = allEntries.slice(start, end);
  } else {
    const important = allEntries.filter((e) => e.role === 'checkpoint' || e.role === 'user' || e.role === 'assistant');
    selected = important.length > 16 ? [...important.slice(0, 4), ...important.slice(-12)] : important;
  }

  let touchedFiles = [];
  try { touchedFiles = JSON.parse(s.touched_files || '[]'); } catch {}

  const formattedEntries = selected.map((e) => ({
    stepIndex: e.step_index,
    role: e.role,
    toolName: e.tool_name,
    timestamp: e.timestamp || s.updated_at,
    text: e.text.length > 2400 ? `${e.text.slice(0, 2400)}\n…(已截断，原长 ${e.text.length} 字符)` : e.text,
    files: e.files ? e.files.split('\n').filter(Boolean).slice(0, 6) : [],
  }));

  const mdLines = [
    `### [Codex] 历史会话记忆：${s.title}`,
    `- Session ID: \`codex:${s.id}\` | Model: \`${s.model}\` | Updated: ${s.updated_at}`,
    s.cwd ? `- 工作目录: \`${s.cwd}\`` : '',
    touchedFiles.length ? `- 涉及文件: ${touchedFiles.slice(0, 8).map((f) => `\`${f}\``).join(', ')}` : '',
    '',
  ].filter(Boolean);

  for (const e of formattedEntries) {
    const roleTag =
      e.role === 'user'
        ? '用户'
        : e.role === 'assistant'
        ? 'AI 回复'
        : e.role === 'checkpoint'
        ? '计划/摘要'
        : `工具 (${e.toolName || 'tool'})`;
    mdLines.push(`**[Step #${e.stepIndex} · ${roleTag}]**\n${e.text}\n`);
  }

  return {
    ok: true,
    conversationId: `codex:${s.id}`,
    source: 'codex',
    sessionTitle: s.title,
    model: s.model,
    updatedAt: s.updated_at,
    touchedFiles: touchedFiles.slice(0, 15),
    entries: formattedEntries,
    markdown: mdLines.join('\n'),
  };
}

// ---------- Claude Code (.claude/projects/*/*.jsonl) ----------

function extractClaudeToolMeta(block) {
  const name = block?.name || 'tool';
  const input = block?.input || {};
  const files = [];
  for (const k of ['file_path', 'path', 'target_file', 'notebook_path']) {
    if (typeof input[k] === 'string' && input[k].startsWith('/')) {
      files.push(input[k]);
    }
  }
  const cmd = typeof input.command === 'string' ? input.command.replace(/\s+/g, ' ').trim() : '';
  const pattern = typeof input.pattern === 'string' ? input.pattern : '';
  const summary = cmd
    ? `${name}: ${cmd}`
    : files.length
    ? `${name}: ${files.join(', ')}`
    : pattern
    ? `${name}: ${pattern}`
    : name;
  return { name, files, summary };
}

function parseClaudeFile(filePath, sessionId, mtimeMs) {
  const stat = fs.statSync(filePath);
  const cached = claudeCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.session;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const entries = [];
  const fileSet = new Set();
  let firstUserPrompt = '';
  let model = '';
  let cwd = '';
  let turns = 0;
  let lastTimestamp = new Date(mtimeMs).toISOString();
  let stepIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj.cwd && !cwd) cwd = obj.cwd;
    const ts = obj.timestamp || lastTimestamp;
    if (obj.timestamp) lastTimestamp = obj.timestamp;

    if (obj.type === 'user' && obj.message) {
      const content = obj.message.content;
      if (typeof content === 'string') {
        const text = cleanNoisePrefix(content);
        if (text) {
          if (!firstUserPrompt) firstUserPrompt = text.replace(/\s+/g, ' ').slice(0, 120);
          entries.push({
            stepIndex: stepIndex++,
            role: 'user',
            timestamp: ts,
            text: text.slice(0, 4000),
            files: extractFilePathsFromText(text).slice(0, 6),
            toolName: null,
          });
        }
      } else if (Array.isArray(content)) {
        const userTexts = [];
        for (const block of content) {
          if (!block) continue;
          if (block.type === 'text' && typeof block.text === 'string') {
            const cleaned = cleanNoisePrefix(block.text);
            if (cleaned) userTexts.push(cleaned);
          } else if (block.type === 'tool_result') {
            const outText =
              typeof block.content === 'string'
                ? block.content
                : Array.isArray(block.content)
                ? block.content.map((c) => c?.text || '').join('\n')
                : '';
            const trimmed = outText.trim();
            if (trimmed) {
              entries.push({
                stepIndex: stepIndex++,
                role: 'tool',
                timestamp: ts,
                text: trimmed.slice(0, 1500),
                files: [],
                toolName: 'tool_result',
              });
            }
          }
        }
        if (userTexts.length) {
          const text = userTexts.join('\n');
          if (!firstUserPrompt) firstUserPrompt = text.replace(/\s+/g, ' ').slice(0, 120);
          entries.push({
            stepIndex: stepIndex++,
            role: 'user',
            timestamp: ts,
            text: text.slice(0, 4000),
            files: extractFilePathsFromText(text).slice(0, 6),
            toolName: null,
          });
        }
      }
    } else if (obj.type === 'assistant' && obj.message) {
      if (obj.message.model) model = obj.message.model;
      const content = obj.message.content;
      const textParts = [];
      const toolSummaries = [];
      const callFiles = [];

      if (typeof content === 'string') {
        if (content.trim()) textParts.push(content.trim());
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (!block) continue;
          if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            textParts.push(block.text.trim());
          } else if (block.type === 'tool_use') {
            const meta = extractClaudeToolMeta(block);
            toolSummaries.push(meta.summary);
            for (const f of meta.files) {
              fileSet.add(f);
              callFiles.push(f);
            }
          }
        }
      }

      if (textParts.length) {
        turns++;
        const text = textParts.join('\n');
        entries.push({
          stepIndex: stepIndex++,
          role: 'assistant',
          timestamp: ts,
          text: text.slice(0, 4000),
          files: [...new Set(callFiles)],
          toolName: null,
        });
      }
      if (toolSummaries.length) {
        entries.push({
          stepIndex: stepIndex++,
          role: 'tool',
          timestamp: ts,
          text: toolSummaries.join('\n').slice(0, 1500),
          files: [...new Set(callFiles)],
          toolName: toolSummaries[0].split(':')[0] || 'tool',
        });
      }
    } else if (obj.type === 'summary' && typeof obj.summary === 'string' && obj.summary.trim()) {
      entries.push({
        stepIndex: stepIndex++,
        role: 'checkpoint',
        timestamp: ts,
        text: obj.summary.trim(),
        files: [],
        toolName: 'summary',
      });
    }
  }

  const session = {
    id: `claude:${sessionId}`,
    source: 'claude',
    filePath,
    cwd,
    mtimeMs: stat.mtimeMs,
    title: firstUserPrompt || `Claude ${sessionId.slice(0, 8)}`,
    fallbackTitle: firstUserPrompt || `Claude ${sessionId.slice(0, 8)}`,
    model: model || 'claude',
    turns,
    totalTokens: 0,
    updatedAt: lastTimestamp,
    touchedFiles: [...fileSet],
    entries,
  };

  claudeCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, session });
  return session;
}

export function loadClaudeSessions() {
  if (!fs.existsSync(CLAUDE_PROJECTS_DIR)) return [];
  const sessions = [];
  let projDirs = [];
  try {
    projDirs = fs.readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const pd of projDirs) {
    if (!pd.isDirectory()) continue;
    const pDir = path.join(CLAUDE_PROJECTS_DIR, pd.name);
    let files = [];
    try {
      files = fs.readdirSync(pDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const fullPath = path.join(pDir, f.name);
      try {
        const stat = fs.statSync(fullPath);
        const sessionId = f.name.slice(0, -'.jsonl'.length);
        const s = parseClaudeFile(fullPath, sessionId, stat.mtimeMs);
        if (s.entries.length > 0) sessions.push(s);
      } catch {}
    }
  }

  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sessions;
}
