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
    maxReplyChars: 2400,
    includeUserPrompt: true,
  },
  channels: {
    feishu: {
      enabled: true,
      webhookUrl: '',
      secret: '',
      atAll: false,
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
    // Compact log if it exceeds 200 lines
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
    // IODisplayWrangler CurrentPowerState: 4 = awake/on, < 4 = dimmed/asleep/off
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
 * Extract the latest turn's prompt, reply, duration, tool calls, and token usage from transcript.jsonl.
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

  // Walk back to the last USER_INPUT to scope this task turn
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

export function buildFeishuCardPayload(notification, feishuCfg) {
  const statusMap = {
    success: { icon: '✅', template: 'green', label: '任务已完成' },
    error: { icon: '❌', template: 'red', label: '任务执行报错' },
    warning: { icon: '⚠️', template: 'orange', label: '任务已暂停 / 达上限' },
    info: { icon: '🔔', template: 'blue', label: '任务进度通知' },
  };
  const st = statusMap[notification.status] || statusMap.info;
  const headerTitle = `${st.icon} ${notification.title || `Antigravity ${st.label}`}`;

  const fields = [];
  if (notification.project) {
    fields.push({ is_short: true, text: { tag: 'lark_md', content: `**项目**\n${notification.project}` } });
  }
  if (notification.durationSec !== undefined && notification.durationSec !== null) {
    fields.push({ is_short: true, text: { tag: 'lark_md', content: `**耗时**\n${fmtDuration(notification.durationSec)}` } });
  }
  if (notification.model) {
    fields.push({ is_short: true, text: { tag: 'lark_md', content: `**模型**\n${notification.model}` } });
  }
  if (notification.tokensText) {
    fields.push({ is_short: true, text: { tag: 'lark_md', content: `**本轮消耗**\n${notification.tokensText}` } });
  }

  const elements = [];
  if (fields.length) {
    elements.push({ tag: 'div', fields });
  }
  if (notification.promptSnippet) {
    elements.push({
      tag: 'markdown',
      content: `**指令：** ${notification.promptSnippet}`,
    });
  }
  elements.push({ tag: 'hr' });

  let bodyMd = notification.body || '（无文本回复）';
  if (feishuCfg?.atAll) {
    bodyMd = `<at id=all></at>\n${bodyMd}`;
  }
  elements.push({ tag: 'markdown', content: bodyMd });

  const footerParts = [
    `Antigravity Notify Bridge`,
    notification.conversationId ? `Session ${notification.conversationId.slice(0, 8)}` : '',
    notification.reason ? `Reason: ${notification.reason}` : '',
    new Date().toLocaleTimeString('zh-CN', { hour12: false }),
  ].filter(Boolean);

  elements.push({
    tag: 'note',
    elements: [{ tag: 'plain_text', content: footerParts.join(' · ') }],
  });

  const payload = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: st.template,
        title: { tag: 'plain_text', content: headerTitle.slice(0, 100) },
      },
      elements,
    },
  };

  if (feishuCfg?.secret && feishuCfg.secret.trim()) {
    const ts = String(Math.floor(Date.now() / 1000));
    payload.timestamp = ts;
    payload.sign = computeFeishuSign(ts, feishuCfg.secret.trim());
  }

  return payload;
}

async function sendFeishu(notification, feishuCfg) {
  const url = (feishuCfg.webhookUrl || '').trim();
  if (!url) return { channel: 'feishu', ok: false, error: 'Webhook URL 未配置' };
  const payload = buildFeishuCardPayload(notification, feishuCfg);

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
      channel: 'feishu',
      ok,
      status: res.status,
      error: ok ? '' : json?.msg || json?.StatusMessage || text.slice(0, 180) || `HTTP ${res.status}`,
    };
  } catch (err) {
    return { channel: 'feishu', ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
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
  const results = [];
  const tasks = [];

  if (cfg.channels.feishu.enabled && cfg.channels.feishu.webhookUrl) {
    tasks.push(sendFeishu(notification, cfg.channels.feishu));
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
    channels: results.map((r) => ({ channel: r.channel, ok: r.ok, error: r.error })),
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
