import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_RUNS_PER_CARD = 5;

// High-speed incremental cache keyed by transcript path -> { mtimeMs, size, commands }
const transcriptCache = new Map();

function labFile(dataDir) {
  return path.join(dataDir, 'lab.json');
}

const STARTER_CARDS = [
  {
    id: 'starter-httpbin',
    kind: 'http',
    name: 'Health Check / HTTP Probe',
    method: 'GET',
    url: '{{url:https://httpbin.org/get}}',
    headers: 'Accept: application/json',
    body: '',
    command: '',
    cwd: '',
    tags: ['http', 'probe'],
    runs: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'starter-git-summary',
    kind: 'cli',
    name: 'Git Branch & Status Snapshot',
    method: 'CLI',
    url: '',
    headers: '',
    body: '',
    command: 'git -C "{{repo:.}}" status -sb && git -C "{{repo:.}}" log -5 --oneline',
    cwd: '',
    tags: ['git', 'diag'],
    runs: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

export function loadLab(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(labFile(dataDir), 'utf8'));
    return {
      cards: Array.isArray(parsed.cards) ? parsed.cards : STARTER_CARDS,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { cards: STARTER_CARDS, updatedAt: new Date().toISOString() };
  }
}

export function saveLab(dataDir, lab) {
  fs.mkdirSync(dataDir, { recursive: true });
  const next = { cards: lab.cards || [], updatedAt: new Date().toISOString() };
  const target = labFile(dataDir);
  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, target);
  return next;
}

export function upsertLabCard(dataDir, input) {
  const lab = loadLab(dataDir);
  const now = new Date().toISOString();
  const id = input.id && String(input.id).trim() ? String(input.id).trim() : crypto.randomBytes(4).toString('hex');
  const idx = lab.cards.findIndex((c) => c.id === id);

  const kind = input.kind === 'http' ? 'http' : 'cli';
  const tags = Array.isArray(input.tags)
    ? [...new Set(input.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 6)
    : typeof input.tags === 'string'
    ? [...new Set(input.tags.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean))].slice(0, 6)
    : [];

  const card = {
    id,
    kind,
    name: String(input.name || (kind === 'http' ? 'Untitled API' : 'Untitled Command')).trim(),
    method: kind === 'http' ? String(input.method || 'GET').toUpperCase() : 'CLI',
    url: String(input.url || '').trim(),
    headers: String(input.headers || '').trim(),
    body: String(input.body || ''),
    command: String(input.command || '').trim(),
    cwd: String(input.cwd || '').trim(),
    tags,
    runs: idx !== -1 ? lab.cards[idx].runs || [] : [],
    createdAt: idx !== -1 ? lab.cards[idx].createdAt : now,
    updatedAt: now,
  };

  if (idx !== -1) lab.cards[idx] = card;
  else lab.cards.unshift(card);

  saveLab(dataDir, lab);
  return { card, lab };
}

export function deleteLabCard(dataDir, id) {
  const lab = loadLab(dataDir);
  lab.cards = lab.cards.filter((c) => c.id !== id);
  saveLab(dataDir, lab);
  return lab;
}

export function interpolate(str, vars = {}) {
  if (!str) return '';
  return str.replace(/\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*))?\s*\}\}/g, (_, key, defVal) => {
    if (vars && Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== '') {
      return String(vars[key]);
    }
    return defVal !== undefined ? defVal : `{{${key}}}`;
  });
}

function parseHeadersText(raw) {
  const out = {};
  if (!raw) return out;
  for (const line of raw.split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function tryPrettyJson(text) {
  const trimmed = (text || '').trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return { formatted: text, isJson: false };
  }
  try {
    return { formatted: JSON.stringify(JSON.parse(trimmed), null, 2), isJson: true };
  } catch {
    return { formatted: text, isJson: false };
  }
}

export async function runLabCard(dataDir, cardId, vars = {}) {
  const lab = loadLab(dataDir);
  const card = lab.cards.find((c) => c.id === cardId);
  if (!card) return { ok: false, error: `Card ${cardId} not found.` };

  const start = performance.now();
  let runRecord;

  if (card.kind === 'http') {
    const url = interpolate(card.url, vars);
    const headers = parseHeadersText(interpolate(card.headers, vars));
    const body = interpolate(card.body, vars);
    const method = card.method || 'GET';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const fetchOpts = { method, headers, signal: controller.signal };
      if (!['GET', 'HEAD'].includes(method) && body.trim()) {
        fetchOpts.body = body;
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      }
      const res = await fetch(url, fetchOpts);
      const rawText = await res.text();
      const clipped = rawText.length > MAX_OUTPUT_BYTES ? rawText.slice(0, MAX_OUTPUT_BYTES) + '\n…(truncated)' : rawText;
      const { formatted, isJson } = tryPrettyJson(clipped);
      const durationMs = Math.round(performance.now() - start);
      const resHeaders = {};
      for (const [k, v] of res.headers.entries()) {
        if (['content-type', 'x-request-id', 'cache-control', 'server', 'content-length'].includes(k.toLowerCase())) {
          resHeaders[k] = v;
        }
      }
      runRecord = {
        id: crypto.randomBytes(3).toString('hex'),
        at: new Date().toISOString(),
        ok: res.ok,
        status: res.status,
        statusText: res.statusText || '',
        durationMs,
        sizeBytes: Buffer.byteLength(rawText, 'utf8'),
        isJson,
        target: `${method} ${url}`,
        headers: resHeaders,
        output: formatted,
        error: '',
      };
    } catch (err) {
      runRecord = {
        id: crypto.randomBytes(3).toString('hex'),
        at: new Date().toISOString(),
        ok: false,
        status: 0,
        statusText: 'NETWORK_ERROR',
        durationMs: Math.round(performance.now() - start),
        sizeBytes: 0,
        isJson: false,
        target: `${method} ${url}`,
        headers: {},
        output: '',
        error: err?.name === 'AbortError' ? 'Request timed out (15s)' : err?.message || String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  } else {
    const renderedCmd = interpolate(card.command, vars);
    const cwd = interpolate(card.cwd, vars) || os.homedir();
    runRecord = await new Promise((resolve) => {
      const child = spawn('bash', ['-lc', renderedCmd], {
        cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
        env: { ...process.env, PATH: `${os.homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}` },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let outChunks = [];
      let errChunks = [];
      let totalBytes = 0;
      let truncated = false;
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, 15_000);

      const onData = (targetArr) => (chunk) => {
        if (totalBytes >= MAX_OUTPUT_BYTES) {
          truncated = true;
          return;
        }
        const remaining = MAX_OUTPUT_BYTES - totalBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        targetArr.push(slice);
        totalBytes += slice.length;
        if (chunk.length > remaining) truncated = true;
      };

      child.stdout.on('data', onData(outChunks));
      child.stderr.on('data', onData(errChunks));

      child.on('close', (code) => {
        clearTimeout(timer);
        const stdout = Buffer.concat(outChunks).toString('utf8');
        const stderr = Buffer.concat(errChunks).toString('utf8');
        const combined = [stdout, stderr ? (stdout ? `\n--- stderr ---\n${stderr}` : stderr) : ''].filter(Boolean).join('');
        const { formatted, isJson } = tryPrettyJson(combined);
        resolve({
          id: crypto.randomBytes(3).toString('hex'),
          at: new Date().toISOString(),
          ok: !timedOut && code === 0,
          status: timedOut ? 124 : code ?? 1,
          statusText: timedOut ? 'TIMEOUT (15s)' : code === 0 ? 'EXIT 0' : `EXIT ${code}`,
          durationMs: Math.round(performance.now() - start),
          sizeBytes: totalBytes,
          isJson,
          target: renderedCmd,
          headers: {},
          output: formatted + (truncated ? '\n…(output capped at 64 KiB)' : ''),
          error: timedOut ? 'Command timed out after 15s' : '',
        });
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({
          id: crypto.randomBytes(3).toString('hex'),
          at: new Date().toISOString(),
          ok: false,
          status: 1,
          statusText: 'SPAWN_ERROR',
          durationMs: Math.round(performance.now() - start),
          sizeBytes: 0,
          isJson: false,
          target: renderedCmd,
          headers: {},
          output: '',
          error: err?.message || String(err),
        });
      });
    });
  }

  card.runs = [runRecord, ...(card.runs || [])].slice(0, MAX_RUNS_PER_CARD);
  card.updatedAt = new Date().toISOString();
  saveLab(dataDir, lab);

  return { ok: true, card, run: runRecord, lab };
}

/**
 * Ultra-fast bounded line diff (< 2ms) comparing two run outputs.
 */
export function diffOutputs(prevText, nextText) {
  const a = String(prevText || '').split('\n').slice(0, 350);
  const b = String(nextText || '').split('\n').slice(0, 350);
  const m = a.length;
  const n = b.length;

  // DP LCS on bounded slice (<= 350x350 = 122k ops -> ~1ms in V8)
  const dp = new Uint16Array((m + 1) * (n + 1));
  const cols = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
      else dp[i * cols + j] = Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
    }
  }

  const lines = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ t: 'eq', v: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      lines.push({ t: 'del', v: a[i] });
      removed++;
      i++;
    } else {
      lines.push({ t: 'add', v: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    lines.push({ t: 'del', v: a[i++] });
    removed++;
  }
  while (j < n) {
    lines.push({ t: 'add', v: b[j++] });
    added++;
  }

  return { added, removed, unchanged: lines.length - added - removed, lines: lines.slice(0, 400) };
}

function stripJsonQuotes(val) {
  if (typeof val !== 'string') return String(val ?? '');
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    try { return JSON.parse(val); } catch { return val.slice(1, -1); }
  }
  return val;
}

/**
 * Parse a `curl ...` shell snippet into structured HTTP fields when possible.
 */
function parseCurlSnippet(cmd) {
  const urlMatch = cmd.match(/https?:\/\/[^\s'"]+/);
  if (!urlMatch) return null;
  const methodMatch = cmd.match(/(?:-X|--request)\s+['"]?([A-Z]+)['"]?/);
  const headerRe = /(?:-H|--header)\s+['"]([^'"]+)['"]/g;
  const headers = [];
  let hm;
  while ((hm = headerRe.exec(cmd)) !== null) headers.push(hm[1]);
  const dataMatch = cmd.match(/(?:-d|--data|--data-raw)\s+('[^']*'|"[^"]*")/);
  let body = '';
  if (dataMatch) {
    body = dataMatch[1].slice(1, -1);
  }
  const method = methodMatch ? methodMatch[1] : body ? 'POST' : 'GET';
  return {
    kind: 'http',
    method,
    url: urlMatch[0],
    headers: headers.join('\n'),
    body,
  };
}

function parseCommandsFromTranscript(filePath) {
  const stat = fs.statSync(filePath);
  const cached = transcriptCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.commands;
  }

  const commands = [];
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || !line.includes('run_command')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type !== 'PLANNER_RESPONSE' || !Array.isArray(obj.tool_calls)) continue;

    for (const tc of obj.tool_calls) {
      if (tc?.name !== 'run_command') continue;
      const rawCmd = tc.args?.CommandLine || tc.args?.command || '';
      const cmd = stripJsonQuotes(rawCmd).trim();
      if (!cmd || cmd.length < 4 || cmd.length > 1200) continue;

      // Peek next step for exit code signal
      let succeeded = null;
      if (i + 1 < lines.length) {
        const nextStr = lines[i + 1];
        if (nextStr.includes('Command exited with code 0')) succeeded = true;
        else if (nextStr.includes('Command exited with code')) succeeded = false;
      }

      const curlParsed = /\bcurl\b/.test(cmd) ? parseCurlSnippet(cmd) : null;
      commands.push({
        command: cmd,
        kind: curlParsed ? 'http' : 'cli',
        parsedHttp: curlParsed,
        succeeded,
        timestamp: obj.created_at || new Date(stat.mtimeMs).toISOString(),
        summary: stripJsonQuotes(tc.args?.toolSummary || '').slice(0, 70),
      });
    }
  }

  transcriptCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, commands });
  return commands;
}

export function harvestHistoryCommands(limit = 35) {
  const t0 = performance.now();
  const files = [];
  for (const root of BRAIN_DIRS) {
    if (!fs.existsSync(root)) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const f = path.join(root, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(f)) continue;
      try { files.push({ f, mtimeMs: fs.statSync(f).mtimeMs }); } catch {}
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const seen = new Map();
  for (const item of files.slice(0, 25)) {
    try {
      for (const c of parseCommandsFromTranscript(item.f)) {
        const key = c.kind === 'http' && c.parsedHttp ? `${c.parsedHttp.method}:${c.parsedHttp.url}` : c.command;
        if (!seen.has(key)) {
          seen.set(key, { ...c, count: 1 });
        } else {
          seen.get(key).count++;
        }
      }
    } catch {}
  }

  const harvested = [...seen.values()]
    .sort((a, b) => (b.timestamp > a.timestamp ? 1 : -1))
    .slice(0, limit);

  return {
    items: harvested,
    scanMs: Number((performance.now() - t0).toFixed(1)),
  };
}
