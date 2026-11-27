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

const historyCache = new Map();

const STARTER_CARDS = [
  {
    id: 'tpl-review',
    title: '深度 Code Review',
    icon: '🔍',
    category: 'Review',
    color: '#38bdf8',
    pinned: true,
    uses: 0,
    template: '请以资深架构师视角，对 {{target:当前改动}} 进行 {{strictness|严格上线门禁|常规PR评审|快速安全扫描}} 级别的代码审查。\n重点关注：\n1. 边界条件、空指针与并发/幂等隐患\n2. 性能瓶颈与内存/资源泄漏风险\n3. 给出按 P0/P1/P2 分级的具体修复代码建议。',
  },
  {
    id: 'tpl-test',
    title: '边界单测生成器',
    icon: '🧪',
    category: 'Testing',
    color: '#10b981',
    pinned: true,
    uses: 0,
    template: '请为 {{target:当前核心函数}} 编写高质量单元测试（框架：{{framework|自动识别|Go testing|Jest/Vitest|Pytest|JUnit}}）。\n要求覆盖：正常主路径、边界值、异常错误注入与并发/幂等场景，并直接运行验证全部通过。',
  },
  {
    id: 'tpl-rfc',
    title: '架构 RFC 方案设计',
    icon: '🏛️',
    category: 'Design',
    color: '#8b5cf6',
    pinned: true,
    uses: 0,
    template: '请针对「{{topic:新模块改造}}」输出一份精炼可落地的架构设计方案（目标规模：{{scale|中小流量|高并发低延迟|离线大数据}}）：\n1. 现状痛点与目标非目标\n2. 至少 2 个候选方案对比（优缺点 & 选型结论）\n3. 核心数据结构/接口契约 + 灰度迁移与回滚策略。',
  },
  {
    id: 'tpl-debug',
    title: '故障根因五问排查',
    icon: '🐛',
    category: 'Debug',
    color: '#f43f5e',
    pinned: false,
    uses: 0,
    template: '遇到如下异常现象：{{symptom:请描述现象或贴报错}}\n请按「假设 → 验证证据 → 排除 → 根因定位 → 最小无副作用修复」五步法排查，先读代码与日志拿事实，不要盲猜。',
  },
  {
    id: 'tpl-perf',
    title: '性能与 SQL 瓶颈体检',
    icon: '⚡',
    category: 'Perf',
    color: '#f59e0b',
    pinned: false,
    uses: 0,
    template: '请对 {{target:当前热点链路}} 做极致性能剖析（目标：{{goal|降低P99延迟|降低CPU与内存|消除N+1查询}}），量化指出主要瓶颈点，按 ROI 从高到低给出改造方案并补齐基准验证。',
  },
  {
    id: 'tpl-refactor',
    title: '零回归安全重构计划',
    icon: '♻️',
    category: 'Refactor',
    color: '#06b6d4',
    pinned: false,
    uses: 0,
    template: '请为 {{target:目标模块}} 制定分阶段、可随时回滚的安全重构计划（目标风格：{{style|高内聚低耦合|精简死代码|拆分大文件}}）。每一步必须保持编译和测试全绿。',
  },
  {
    id: 'tpl-pr',
    title: 'PR / MR 说明生成',
    icon: '📝',
    category: 'Docs',
    color: '#ec4899',
    pinned: false,
    uses: 0,
    template: '请读取当前 Git 改动，生成一份清晰易评审的 {{lang|中文|English}} PR/MR 描述：包含背景动机、核心改动点（按模块分组）、风险评估、回滚方案以及验证结果。',
  },
  {
    id: 'tpl-walkthrough',
    title: '新仓库/模块导读图谱',
    icon: '🗺️',
    category: 'Docs',
    color: '#14b8a6',
    pinned: false,
    uses: 0,
    template: '请帮我快速梳理 {{module:当前项目}} 的核心架构：入口文件、关键数据流（用 Mermaid 流程图表示）、核心抽象与状态存储位置，用最精炼的工程师语言讲清。',
  },
];

function deckFile(dataDir) {
  return path.join(dataDir, 'deck.json');
}

export function loadDeck(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(deckFile(dataDir), 'utf8'));
    return {
      cards: Array.isArray(parsed.cards) && parsed.cards.length ? parsed.cards : STARTER_CARDS,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { cards: STARTER_CARDS, updatedAt: new Date().toISOString() };
  }
}

export function saveDeck(dataDir, deck) {
  fs.mkdirSync(dataDir, { recursive: true });
  const next = { cards: deck.cards || [], updatedAt: new Date().toISOString() };
  const target = deckFile(dataDir);
  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, target);
  return next;
}

export function upsertDeckCard(dataDir, input) {
  const deck = loadDeck(dataDir);
  const id = input.id && String(input.id).trim() ? String(input.id).trim() : crypto.randomBytes(4).toString('hex');
  const idx = deck.cards.findIndex((c) => c.id === id);
  const prev = idx !== -1 ? deck.cards[idx] : null;

  const card = {
    id,
    title: String(input.title || prev?.title || 'Untitled Prompt').trim(),
    icon: String(input.icon || prev?.icon || '✨').slice(0, 4),
    category: String(input.category || prev?.category || 'Custom').trim(),
    color: String(input.color || prev?.color || '#8b5cf6'),
    pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(prev?.pinned),
    uses: prev ? prev.uses || 0 : 0,
    template: String(input.template ?? prev?.template ?? ''),
  };

  if (idx !== -1) deck.cards[idx] = card;
  else deck.cards.unshift(card);

  saveDeck(dataDir, deck);
  return { card, deck };
}

export function deleteDeckCard(dataDir, id) {
  const deck = loadDeck(dataDir);
  deck.cards = deck.cards.filter((c) => c.id !== id);
  saveDeck(dataDir, deck);
  return deck;
}

export function recordDeckUse(dataDir, id) {
  const deck = loadDeck(dataDir);
  const card = deck.cards.find((c) => c.id === id);
  if (card) {
    card.uses = (card.uses || 0) + 1;
    saveDeck(dataDir, deck);
  }
  return deck;
}

function parseUserPrompts(filePath) {
  const stat = fs.statSync(filePath);
  const cached = historyCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.prompts;

  const prompts = [];
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  for (const line of lines) {
    if (!line.includes('USER_INPUT')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type !== 'USER_INPUT' || !obj.content) continue;
    const m = obj.content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
    const text = (m ? m[1] : obj.content).trim();
    if (text.length >= 20 && text.length <= 1800) {
      prompts.push({ text, timestamp: obj.created_at || new Date(stat.mtimeMs).toISOString() });
    }
  }
  historyCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, prompts });
  return prompts;
}

export function mineHistoryPrompts(limit = 20) {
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

  const map = new Map();
  for (const item of files.slice(0, 30)) {
    try {
      for (const p of parseUserPrompts(item.f)) {
        const norm = p.text.replace(/\s+/g, ' ').slice(0, 120).toLowerCase();
        const existing = map.get(norm);
        if (existing) {
          existing.count++;
          if (p.timestamp > existing.timestamp) existing.timestamp = p.timestamp;
        } else {
          map.set(norm, { text: p.text, count: 1, timestamp: p.timestamp, chars: p.text.length });
        }
      }
    } catch {}
  }

  const mined = [...map.values()]
    .sort((a, b) => b.count - a.count || b.chars - a.chars)
    .slice(0, limit);

  return { items: mined, scanMs: Number((performance.now() - t0).toFixed(1)) };
}
