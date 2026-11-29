import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  enabled: true,
  rules: {
    minDurationSec: 20,
    onlyWhenAwayOrScreenOff: false,
    idleThresholdSec: 60,
    alwaysNotifyOnError: true,
    ignoreUserCanceled: true,
    autoChunk: true,
    chunkMaxChars: 2800,
    maxChunks: 8,
    maxReplyChars: 2800,
    includeUserPrompt: true,
  },
  channels: {
    feishu: {
      enabled: true,
      webhookUrl: '',
      secret: '',
      atAll: false,
      showRemoteControlBtn: true,
      remoteControlInstanceId: '',
    },
    bark: {
      enabled: false,
      endpoint: '', // e.g. https://api.day.app/<device_key>
      group: 'Antigravity',
    },
    webhook: {
      enabled: false,
      url: '',
      format: 'json', // 'json' | 'slack' | 'dingtalk'
    },
  },
};

function configPath(dataDir) {
  return path.join(dataDir, 'config.json');
}

function historyPath(dataDir) {
  return path.join(dataDir, 'history.jsonl');
}

export function loadConfig(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(dataDir), 'utf8'));
    return {
      enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : DEFAULT_CONFIG.enabled,
      rules: { ...DEFAULT_CONFIG.rules, ...(parsed.rules || {}) },
      channels: {
        feishu: { ...DEFAULT_CONFIG.channels.feishu, ...(parsed.channels?.feishu || {}) },
        bark: { ...DEFAULT_CONFIG.channels.bark, ...(parsed.channels?.bark || {}) },
        webhook: { ...DEFAULT_CONFIG.channels.webhook, ...(parsed.channels?.webhook || {}) },
      },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(dataDir, patch) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cur = loadConfig(dataDir);
  const next = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    rules: { ...cur.rules, ...(patch.rules || {}) },
    channels: {
      feishu: { ...cur.channels.feishu, ...(patch.channels?.feishu || {}) },
      bark: { ...cur.channels.bark, ...(patch.channels?.bark || {}) },
      webhook: { ...cur.channels.webhook, ...(patch.channels?.webhook || {}) },
    },
  };
  const target = configPath(dataDir);
  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  return next;
}

export function maskSecret(str) {
  if (!str) return '';
  if (str.length <= 8) return '****';
  return `${str.slice(0, 4)}****${str.slice(-4)}`;
}

export function appendHistory(dataDir, entry) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = historyPath(dataDir);
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > 200) {
      fs.writeFileSync(file, lines.slice(-120).join('\n') + '\n');
    }
  } catch {}
}

export function readHistory(dataDir, limit = 30) {
  try {
    const file = historyPath(dataDir);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .reverse()
      .map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function clearHistory(dataDir) {
  try {
    const file = historyPath(dataDir);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {}
}

/**
 * Fast (<12ms) macOS display-sleep & user-idle detection.
 */
export function detectScreenState() {
  if (process.platform !== 'darwin') {
    return { supported: false, displayAsleep: false, idleSec: 0 };
  }
  let idleSec = 0;
  let displayAsleep = false;

  try {
    const out = execFileSync('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], {
      encoding: 'utf8',
      timeout: 800,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    if (m) idleSec = Math.floor(Number(m[1]) / 1e9);
  } catch {}

  try {
    const pm = execFileSync('pmset', ['-g', 'powerstate', 'IODisplayWrangler'], {
      encoding: 'utf8',
      timeout: 800,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = pm.match(/IODisplayWrangler\s+(\d+)/);
    if (m && Number(m[1]) < 4) displayAsleep = true;
  } catch {}

  return { supported: true, displayAsleep, idleSec };
}

function cleanUserText(content) {
  if (!content) return '';
  const m = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return (m ? m[1] : content).trim();
}

function fmtTok(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

/**
 * Extract the latest turn's prompt, full reply, duration, tool calls, and token usage from transcript_full.jsonl.
 */
export function extractLatestTurnFromTranscript(transcriptPath, conversationId = '') {
  const candidates = [];
  if (transcriptPath) {
    const dir = path.dirname(transcriptPath);
    candidates.push(path.join(dir, 'transcript_full.jsonl'));
    candidates.push(transcriptPath);
  }
  if (conversationId) {
    for (const app of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
      const dir = path.join(os.homedir(), '.gemini', app, 'brain', conversationId, '.system_generated', 'logs');
      candidates.push(path.join(dir, 'transcript_full.jsonl'));
      candidates.push(path.join(dir, 'transcript.jsonl'));
    }
  }

  let file = null;
  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      file = c;
      break;
    }
  }
  if (!file) return null;

  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split('\n');
  const steps = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try { steps.push(JSON.parse(t)); } catch {}
  }
  if (!steps.length) return null;

  let lastUserIdx = -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].type === 'USER_INPUT') {
      lastUserIdx = i;
      break;
    }
  }
  const startIdx = lastUserIdx !== -1 ? lastUserIdx : 0;
  const userPrompt = lastUserIdx !== -1 ? cleanUserText(steps[lastUserIdx].content || '') : '';
  const startMs = steps[startIdx]?.created_at ? Date.parse(steps[startIdx].created_at) : 0;

  let model = '';
  let lastReply = '';
  let turnToolCalls = 0;
  let turnModelSteps = 0;
  let turnInputTokens = 0;
  let turnCacheTokens = 0;
  let turnOutputTokens = 0;
  let latestContextTokens = 0;

  for (let i = startIdx; i < steps.length; i++) {
    const s = steps[i];
    if (s.type === 'PLANNER_RESPONSE') {
      turnModelSteps++;
      if (s.model) model = s.model;
      const inp = s.input_tokens || 0;
      const cache = s.cache_read_tokens || 0;
      const out = s.output_tokens || 0;
      turnInputTokens += inp;
      turnCacheTokens += cache;
      turnOutputTokens += out;
      latestContextTokens = inp + cache;
      if (Array.isArray(s.tool_calls)) turnToolCalls += s.tool_calls.length;
      if (s.content && s.content.trim()) lastReply = s.content.trim();
    }
  }

  const elapsedSec = startMs > 0 ? Math.max(1, Math.round((Date.now() - startMs) / 1000)) : 0;
  return {
    userPrompt,
    reply: lastReply,
    model: model || 'unknown',
    elapsedSec,
    turnModelSteps,
    turnToolCalls,
    turnTotalTokens: turnInputTokens + turnCacheTokens + turnOutputTokens,
    turnOutputTokens,
    latestContextTokens,
  };
}

/**
 * Compute official Feishu/Lark Custom Bot v2 HMAC-SHA256 signature.
 */
export function computeFeishuSign(timestampSec, secret) {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

/* ---------------- Markdown Parsing, Smart Chunking & Feishu Card 2.0 Conversion ---------------- */

const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

/**
 * Clean local file:// and customization:// links that phones cannot open into crisp inline code.
 */
export function normalizeMarkdownForFeishu(md) {
  if (!md) return '';
  return String(md)
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]]+)\]\((?:file|customization|conversation):\/\/[^)]+\)/g, '`$1`')
    .trim();
}

/**
 * Parse Markdown into atomic blocks: 'code' | 'table' | 'text'.
 * Guarantees code fences are never mis-parsed as tables or split carelessly.
 */
export function parseMarkdownBlocks(md) {
  const lines = normalizeMarkdownForFeishu(md).split('\n');
  const blocks = [];
  let textBuf = [];

  const flushText = () => {
    const joined = textBuf.join('\n').trim();
    if (joined) blocks.push({ type: 'text', raw: joined });
    textBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```+|~~~+)(.*)$/);
    if (fenceMatch) {
      flushText();
      const fence = fenceMatch[1];
      const fenceChar = fence[0];
      const lang = fenceMatch[2].trim();
      const codeLines = [line];
      i++;
      while (i < lines.length) {
        codeLines.push(lines[i]);
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fence.length},}\\s*$`);
        if (closeRe.test(lines[i])) {
          i++;
          break;
        }
        i++;
      }
      // Ensure fence is properly closed
      const lastLine = codeLines[codeLines.length - 1] || '';
      if (!new RegExp(`^\\s*${fenceChar}{${fence.length},}\\s*$`).test(lastLine)) {
        codeLines.push(fence);
      }
      blocks.push({ type: 'code', fence, lang, raw: codeLines.join('\n') });
      continue;
    }

    // Detect GFM Markdown table: header row + separator row
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      if (headers.length >= 2) {
        flushText();
        const sepLine = lines[i + 1];
        const rawLines = [line, sepLine];
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^\s*(```|~~~)/.test(lines[i])) {
          rawLines.push(lines[i]);
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        blocks.push({ type: 'table', headers, sepLine, rows, raw: rawLines.join('\n') });
        continue;
      }
    }

    textBuf.push(line);
    i++;
  }
  flushText();
  return blocks;
}

function splitOversizedText(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const parts = [];
  const paragraphs = text.split(/\n{2,}/);
  let cur = '';
  for (const para of paragraphs) {
    if (!cur) {
      if (para.length <= maxChars) {
        cur = para;
      } else {
        // Split by single line
        const lines = para.split('\n');
        for (const ln of lines) {
          if (cur && cur.length + 1 + ln.length > maxChars) {
            parts.push(cur);
            cur = '';
          }
          if (ln.length <= maxChars) {
            cur = cur ? `${cur}\n${ln}` : ln;
          } else {
            if (cur) { parts.push(cur); cur = ''; }
            for (let k = 0; k < ln.length; k += maxChars) {
              parts.push(ln.slice(k, k + maxChars));
            }
          }
        }
      }
    } else if (cur.length + 2 + para.length <= maxChars) {
      cur = `${cur}\n\n${para}`;
    } else {
      parts.push(cur);
      if (para.length <= maxChars) {
        cur = para;
      } else {
        cur = '';
        for (const sub of splitOversizedText(para, maxChars)) {
          parts.push(sub);
        }
      }
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

function splitOversizedCode(block, maxChars) {
  if (block.raw.length <= maxChars) return [block.raw];
  const openFence = `${block.fence}${block.lang || ''}`;
  const closeFence = block.fence;
  const overhead = openFence.length + closeFence.length + 4;
  const innerBudget = Math.max(200, maxChars - overhead);
  const allLines = block.raw.split('\n');
  const innerLines = allLines.slice(1, allLines.length - 1);

  const pieces = [];
  let cur = [];
  let curLen = 0;
  for (const ln of innerLines) {
    if (cur.length && curLen + ln.length + 1 > innerBudget) {
      pieces.push(`${openFence}\n${cur.join('\n')}\n${closeFence}`);
      cur = [];
      curLen = 0;
    }
    cur.push(ln);
    curLen += ln.length + 1;
  }
  if (cur.length) pieces.push(`${openFence}\n${cur.join('\n')}\n${closeFence}`);
  return pieces.length ? pieces : [block.raw];
}

function splitOversizedTable(block, maxChars) {
  if (block.raw.length <= maxChars) return [block.raw];
  const headerLine = `| ${block.headers.join(' | ')} |`;
  const sepLine = block.sepLine || `| ${block.headers.map(() => '---').join(' | ')} |`;
  const prefix = `${headerLine}\n${sepLine}`;
  const pieces = [];
  let curRows = [];
  let curLen = prefix.length;

  for (const row of block.rows) {
    const rowStr = `| ${row.join(' | ')} |`;
    if (curRows.length && curLen + rowStr.length + 1 > maxChars) {
      pieces.push(`${prefix}\n${curRows.join('\n')}`);
      curRows = [];
      curLen = prefix.length;
    }
    curRows.push(rowStr);
    curLen += rowStr.length + 1;
  }
  if (curRows.length) pieces.push(`${prefix}\n${curRows.join('\n')}`);
  return pieces.length ? pieces : [block.raw];
}

/**
 * Split full Markdown cleanly into card-sized chunks without breaking code fences or tables.
 */
export function splitMarkdownIntoChunks(md, maxChars = 2800, maxChunks = 8) {
  const clean = normalizeMarkdownForFeishu(md);
  if (!clean) return ['（无文本回复）'];
  const budget = Math.max(600, Math.min(6000, Number(maxChars) || 2800));
  const limit = Math.max(1, Math.min(15, Number(maxChunks) || 8));

  const blocks = parseMarkdownBlocks(clean);
  const atomicPieces = [];
  for (const b of blocks) {
    if (b.raw.length <= budget) {
      atomicPieces.push(b.raw);
    } else if (b.type === 'code') {
      atomicPieces.push(...splitOversizedCode(b, budget));
    } else if (b.type === 'table') {
      atomicPieces.push(...splitOversizedTable(b, budget));
    } else {
      atomicPieces.push(...splitOversizedText(b.raw, budget));
    }
  }

  const chunks = [];
  let cur = '';
  for (const piece of atomicPieces) {
    if (!cur) {
      cur = piece;
    } else if (cur.length + 2 + piece.length <= budget) {
      cur = `${cur}\n\n${piece}`;
    } else {
      chunks.push(cur);
      cur = piece;
    }
  }
  if (cur) chunks.push(cur);

  if (chunks.length > limit) {
    const kept = chunks.slice(0, limit);
    const omitted = chunks.length - limit;
    kept[kept.length - 1] += `\n\n> ⚠️ 回复过长（共 ${chunks.length} 段），已按上限推送前 ${limit} 段，省略最后 ${omitted} 段，完整内容请点击下方按钮或回到 Antigravity 查看。`;
    return kept;
  }
  return chunks;
}

/**
 * Convert a Markdown chunk into Feishu Card JSON 2.0 body.elements:
 * - Standard Markdown (headings, fenced code blocks, lists, quotes, bold/links) -> tag: "markdown"
 * - GFM pipe tables -> native Schema 2.0 tag: "table" (data_type: "lark_md")
 */
export function markdownToFeishu2Elements(chunkMd) {
  const blocks = parseMarkdownBlocks(chunkMd);
  const elements = [];
  let mdBuf = [];
  let tableCount = 0;

  const flushMd = () => {
    const content = mdBuf.join('\n\n').trim();
    if (content) elements.push({ tag: 'markdown', content });
    mdBuf = [];
  };

  for (const b of blocks) {
    if (b.type === 'table' && tableCount < 5 && b.headers.length >= 2 && b.rows.length >= 1) {
      flushMd();
      tableCount++;
      const colCount = Math.min(6, b.headers.length);
      const columns = [];
      for (let c = 0; c < colCount; c++) {
        columns.push({
          name: `c${c}`,
          display_name: (b.headers[c] || `列${c + 1}`).replace(/[*`]/g, '').slice(0, 40),
          data_type: 'lark_md',
          width: 'auto',
          horizontal_align: 'left',
        });
      }
      const rows = b.rows.slice(0, 30).map((r) => {
        const obj = {};
        for (let c = 0; c < colCount; c++) {
          let val = r[c] ?? '';
          if (c === colCount - 1 && r.length > colCount) {
            val = [val, ...r.slice(colCount)].filter(Boolean).join(' · ');
          }
          obj[`c${c}`] = String(val).replace(/\n+/g, ' ').slice(0, 300);
        }
        return obj;
      });
      elements.push({
        tag: 'table',
        page_size: Math.min(10, Math.max(1, rows.length)),
        row_height: 'low',
        header_style: {
          text_align: 'left',
          text_size: 'normal',
          background_style: 'grey',
          text_color: 'default',
          bold: true,
          lines: 1,
        },
        columns,
        rows,
      });
    } else {
      mdBuf.push(b.raw);
    }
  }
  flushMd();

  if (!elements.length) {
    elements.push({ tag: 'markdown', content: '（无文本回复）' });
  }
  return elements;
}

function buildRemoteControlUrl(feishuCfg, conversationId) {
  const inst = (feishuCfg?.remoteControlInstanceId || '').trim();
  if (inst && conversationId) {
    return `https://antigravity.google.com/r/${encodeURIComponent(inst)}?p=${encodeURIComponent(`c/${conversationId}`)}`;
  }
  if (inst) {
    return `https://antigravity.google.com/r/${encodeURIComponent(inst)}`;
  }
  return 'https://antigravity.google.com';
}

function signFeishuPayload(payload, secret) {
  if (secret && secret.trim()) {
    const ts = String(Math.floor(Date.now() / 1000));
    payload.timestamp = ts;
    payload.sign = computeFeishuSign(ts, secret.trim());
  }
  return payload;
}

/**
 * Build one or more Feishu Card JSON Schema 2.0 payloads for a notification.
 */
export function buildFeishuCardPayloads(notification, feishuCfg = {}, rules = DEFAULT_CONFIG.rules) {
  const statusMap = {
    success: { icon: '✅', template: 'green', label: '任务已完成' },
    error: { icon: '❌', template: 'red', label: '任务执行报错' },
    warning: { icon: '⚠️', template: 'orange', label: '任务已暂停 / 达上限' },
    info: { icon: '🔔', template: 'blue', label: '任务进度通知' },
  };
  const st = statusMap[notification.status] || statusMap.info;
  const baseTitle = `${st.icon} ${notification.title || `Antigravity ${st.label}`}`;

  const autoChunk = rules?.autoChunk !== false;
  const chunkMaxChars = Math.max(600, Math.min(6000, Number(rules?.chunkMaxChars || rules?.maxReplyChars || 2800)));
  const maxChunks = autoChunk ? Math.max(1, Math.min(15, Number(rules?.maxChunks || 8))) : 1;

  const chunks = splitMarkdownIntoChunks(notification.body || '（无文本回复）', chunkMaxChars, maxChunks);
  const totalParts = chunks.length;

  const metaParts = [
    notification.project ? `项目: ${notification.project}` : '',
    notification.durationSec !== undefined && notification.durationSec !== null ? `耗时: ${fmtDuration(notification.durationSec)}` : '',
    notification.model ? `模型: ${notification.model}` : '',
    notification.tokensText || '',
  ].filter(Boolean);

  const footerParts = [
    'Antigravity Notify Bridge',
    notification.conversationId ? `Session ${notification.conversationId.slice(0, 8)}` : '',
    notification.reason ? `${notification.reason}` : '',
    new Date().toLocaleTimeString('zh-CN', { hour12: false }),
  ].filter(Boolean);

  const showRcBtn = feishuCfg?.showRemoteControlBtn !== false;
  const rcUrl = buildRemoteControlUrl(feishuCfg, notification.conversationId);

  return chunks.map((chunkMd, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === totalParts - 1;
    const partSuffix = totalParts > 1 ? ` (${idx + 1}/${totalParts})` : '';
    const title = `${baseTitle.slice(0, 88)}${partSuffix}`;
    const subtitle = isFirst
      ? (metaParts.join(' · ') || 'Markdown 完整推送').slice(0, 140)
      : `续接上文 · 第 ${idx + 1} / ${totalParts} 段${notification.project ? ` · ${notification.project}` : ''}`;

    const elements = [];

    if (isFirst && feishuCfg?.atAll) {
      elements.push({ tag: 'markdown', content: '<at id=all></at>' });
    }
    if (isFirst && notification.promptSnippet) {
      elements.push({
        tag: 'markdown',
        content: `> **指令：** ${notification.promptSnippet}`,
      });
      elements.push({ tag: 'hr' });
    }

    elements.push(...markdownToFeishu2Elements(chunkMd));

    if (isLast && showRcBtn) {
      elements.push({ tag: 'hr' });
      elements.push({
        tag: 'button',
        type: 'primary_filled',
        size: 'small',
        text: {
          tag: 'plain_text',
          content: feishuCfg?.remoteControlInstanceId ? '📱 在手机上继续回复此会话 (Remote Control)' : '📱 打开 Antigravity Remote Control 手机续聊',
        },
        behaviors: [
          {
            type: 'open_url',
            default_url: rcUrl,
            pc_url: rcUrl,
            ios_url: rcUrl,
            android_url: rcUrl,
          },
        ],
      });
    }

    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${footerParts.join(' · ')}${totalParts > 1 ? ` · Part ${idx + 1}/${totalParts}` : ''}</font>`,
    });

    const payload = {
      msg_type: 'interactive',
      card: {
        schema: '2.0',
        config: {
          wide_screen_mode: true,
          enable_forward: true,
        },
        header: {
          template: st.template,
          title: { tag: 'plain_text', content: title },
          subtitle: { tag: 'plain_text', content: subtitle },
        },
        body: {
          elements,
        },
      },
    };

    return signFeishuPayload(payload, feishuCfg?.secret);
  });
}

// Backward-compatible single-card helper
export function buildFeishuCardPayload(notification, feishuCfg, rules) {
  return buildFeishuCardPayloads(notification, feishuCfg, rules)[0];
}

async function postFeishuOnce(url, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const ok = res.ok && (!json || (json.code === 0 || json.StatusCode === 0));
    return {
      ok,
      status: res.status,
      error: ok ? '' : json?.msg || json?.StatusMessage || text.slice(0, 180) || `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function sendFeishu(notification, feishuCfg, rules) {
  const url = (feishuCfg.webhookUrl || '').trim();
  if (!url) return { channel: 'feishu', ok: false, error: 'Webhook URL 未配置', chunksSent: 0 };

  const payloads = buildFeishuCardPayloads(notification, feishuCfg, rules);
  let sent = 0;
  let lastStatus = 200;

  for (let i = 0; i < payloads.length; i++) {
    // Re-sign each part right before sending if secret is set
    if (i > 0 && feishuCfg?.secret) {
      signFeishuPayload(payloads[i], feishuCfg.secret);
    }
    const r = await postFeishuOnce(url, payloads[i]);
    lastStatus = r.status || lastStatus;
    if (!r.ok) {
      return {
        channel: 'feishu',
        ok: sent > 0 && sent === payloads.length,
        status: lastStatus,
        chunksSent: sent,
        totalChunks: payloads.length,
        error: `第 ${i + 1}/${payloads.length} 张卡片发送失败: ${r.error}`,
      };
    }
    sent++;
    // Pace sequential chunks (250ms) so Feishu preserves arrival order and respects 5 req/s rate limit
    if (i < payloads.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return {
    channel: 'feishu',
    ok: true,
    status: lastStatus,
    chunksSent: sent,
    totalChunks: payloads.length,
    error: '',
  };
}

async function sendBark(notification, barkCfg) {
  const base = (barkCfg.endpoint || '').trim().replace(/\/+$/, '');
  if (!base) return { channel: 'bark', ok: false, error: 'Bark Endpoint 未配置' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: notification.title || 'Antigravity 通知',
        body: (notification.body || '').slice(0, 800),
        group: barkCfg.group || 'Antigravity',
      }),
      signal: controller.signal,
    });
    return { channel: 'bark', ok: res.ok, status: res.status, error: res.ok ? '' : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'bark', ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function sendGenericWebhook(notification, whCfg) {
  const url = (whCfg.url || '').trim();
  if (!url) return { channel: 'webhook', ok: false, error: 'Webhook URL 未配置' };

  let body;
  if (whCfg.format === 'slack') {
    body = { text: `*${notification.title}*\n${notification.body}` };
  } else if (whCfg.format === 'dingtalk') {
    body = { msgtype: 'markdown', markdown: { title: notification.title, text: `### ${notification.title}\n\n${notification.body}` } };
  } else {
    body = { event: 'antigravity_notification', ...notification, timestamp: new Date().toISOString() };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { channel: 'webhook', ok: res.ok, status: res.status, error: res.ok ? '' : `HTTP ${res.status}` };
  } catch (err) {
    return { channel: 'webhook', ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function dispatchNotification(dataDir, notification, options = {}) {
  const cfg = loadConfig(dataDir);
  if (!cfg.enabled && options.source !== 'test_button') {
    const err = 'Notify Bridge 总开关已暂停，跳过推送。';
    appendHistory(dataDir, {
      outcome: 'skipped',
      reason: err,
      source: options.source || 'manual',
      title: notification.title,
      conversationId: notification.conversationId || '',
    });
    return { ok: false, error: err, results: [] };
  }
  const results = [];
  const tasks = [];

  if (cfg.channels.feishu.enabled && cfg.channels.feishu.webhookUrl) {
    tasks.push(sendFeishu(notification, cfg.channels.feishu, cfg.rules));
  }
  if (cfg.channels.bark.enabled && cfg.channels.bark.endpoint) {
    tasks.push(sendBark(notification, cfg.channels.bark));
  }
  if (cfg.channels.webhook.enabled && cfg.channels.webhook.url) {
    tasks.push(sendGenericWebhook(notification, cfg.channels.webhook));
  }

  if (tasks.length === 0) {
    const err = '尚未启用或配置任何推送渠道（请先填写飞书机器人 Webhook URL）。';
    appendHistory(dataDir, {
      outcome: 'skipped',
      reason: err,
      source: options.source || 'manual',
      title: notification.title,
      conversationId: notification.conversationId || '',
    });
    return { ok: false, error: err, results: [] };
  }

  const settled = await Promise.all(tasks);
  for (const r of settled) results.push(r);
  const anyOk = results.some((r) => r.ok);

  appendHistory(dataDir, {
    outcome: anyOk ? 'sent' : 'failed',
    source: options.source || 'manual',
    title: notification.title,
    status: notification.status,
    durationSec: notification.durationSec ?? null,
    conversationId: notification.conversationId || '',
    channels: results.map((r) => ({
      channel: r.channel,
      ok: r.ok,
      chunksSent: r.chunksSent,
      totalChunks: r.totalChunks,
      error: r.error,
    })),
  });

  return {
    ok: anyOk,
    results,
    error: anyOk ? '' : results.map((r) => `${r.channel}: ${r.error}`).join('; '),
  };
}

export function formatTokensHelper(n) {
  return fmtTok(n);
}
