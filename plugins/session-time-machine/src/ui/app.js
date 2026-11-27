import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const app = new App({ name: 'Session Time Machine', version: '1.0.0' }, {});

const state = {
  data: null,
  query: '',
  source: 'all',
  role: 'all',
  days: 0,
  loading: false,
  caps: {},
  basket: [], // [{ key, title, stepIndex, markdown }]
  excerpts: new Map(), // key -> excerptData
  toast: '',
  toastTimer: null,
  debounceTimer: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  state.toast = msg;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toast = '';
    render();
  }, 3500);
  render();
}

function highlight(text, query) {
  const escaped = esc(text);
  const terms = String(query || '')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 1);
  if (!terms.length) return escaped;
  const pattern = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  try {
    return escaped.replace(new RegExp(`(${pattern})`, 'gi'), '<mark>$1</mark>');
  } catch {
    return escaped;
  }
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sourceLabel(src) {
  if (src === 'codex') return 'Codex';
  if (src === 'claude') return 'Claude';
  return 'AGY';
}

function roleLabel(role, toolName) {
  if (role === 'user') return '用户提问';
  if (role === 'assistant') return 'AI 回复';
  if (role === 'checkpoint') return '压缩摘要';
  if (role === 'files') return '涉及文件';
  return toolName ? `工具: ${toolName}` : '工具/命令';
}

async function runSearch() {
  state.loading = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_search_sessions',
      arguments: {
        query: state.query,
        source: state.source,
        role: state.role,
        days: state.days,
        limit: 25,
      },
    });
    if (res && res.structuredContent) {
      state.data = res.structuredContent;
    }
  } catch (err) {
    showToast(`搜索失败: ${err?.message || err}`);
  } finally {
    state.loading = false;
    render();
  }
}

async function fetchExcerpt(conversationId, stepIndex, key) {
  if (state.excerpts.has(key)) {
    state.excerpts.delete(key);
    render();
    return null;
  }
  try {
    const args = { conversation_id: conversationId, radius: 3 };
    if (typeof stepIndex === 'number') args.step_index = stepIndex;
    const res = await app.callServerTool({ name: 'app_get_excerpt', arguments: args });
    if (res?.structuredContent?.ok) {
      state.excerpts.set(key, res.structuredContent);
      render();
      return res.structuredContent;
    }
  } catch (err) {
    showToast(`加载上下文失败: ${err?.message || err}`);
  }
  return null;
}

async function getOrFetchMarkdown(conversationId, stepIndex, key) {
  let ex = state.excerpts.get(key);
  if (!ex) {
    const args = { conversation_id: conversationId, radius: 2 };
    if (typeof stepIndex === 'number') args.step_index = stepIndex;
    const res = await app.callServerTool({ name: 'app_get_excerpt', arguments: args });
    if (res?.structuredContent?.ok) {
      ex = res.structuredContent;
    }
  }
  return ex;
}

async function attachMarkdownToChat(markdown, label) {
  if (!state.caps?.updateModelContext) {
    try {
      await navigator.clipboard.writeText(markdown);
      showToast(`当前为全局视图，已复制「${label}」Markdown 到剪贴板`);
    } catch {
      showToast('当前为全局视图（无绑定对话），请在右侧辅助栏打开以直接挂载');
    }
    return;
  }
  try {
    await app.updateModelContext({
      content: [{ type: 'text', text: markdown }],
    });
    showToast(`已挂载「${label}」到当前对话上下文，发送下一条消息即自动生效！`);
  } catch (err) {
    showToast(`挂载失败: ${err?.message || err}`);
  }
}

async function openFileInAuxPane(filePath) {
  try {
    const uri = filePath.startsWith('file://') ? filePath : `file://${encodeURI(filePath)}`;
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
    if (res?.isError) {
      showToast(`无法在当前视图打开文件：${filePath.split('/').pop()}`);
    }
  } catch {
    showToast(`仅右侧辅助栏支持直接打开文件：${filePath}`);
  }
}

function renderExcerpt(ex, key) {
  if (!ex) return '';
  const items = (ex.entries || [])
    .map(
      (e) => `
      <div class="ex-entry role-${esc(e.role)}">
        <div class="card-meta">
          <span class="badge role-${esc(e.role)}">${esc(roleLabel(e.role, e.toolName))}</span>
          <span>#${e.stepIndex}</span>
          <span>${esc(fmtDate(e.timestamp))}</span>
        </div>
        <div class="ex-text">${esc(e.text)}</div>
      </div>
    `
    )
    .join('');
  return `
    <div class="excerpt-box">
      ${items}
      <div class="card-actions">
        <button class="btn btn-sm btn-primary" data-attach-excerpt="${esc(key)}">📌 挂载这段完整上下文</button>
        <button class="btn btn-sm" data-copy-excerpt="${esc(key)}">📋 复制 Markdown</button>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  const data = state.data;
  const canAttach = Boolean(state.caps?.updateModelContext);

  const sc = data?.sourceCounts || {};
  const sources = [
    { id: 'all', label: `全部来源${data ? ` (${data.totalSessions})` : ''}` },
    { id: 'antigravity', label: `Antigravity${sc.antigravity != null ? ` (${sc.antigravity})` : ''}` },
    { id: 'codex', label: `Codex${sc.codex != null ? ` (${sc.codex})` : ''}` },
    { id: 'claude', label: `Claude${sc.claude != null ? ` (${sc.claude})` : ''}` },
  ];

  const roles = [
    { id: 'all', label: '全部' },
    { id: 'decisions', label: '对话与决策' },
    { id: 'user', label: '用户提问' },
    { id: 'assistant', label: 'AI 回复' },
    { id: 'tools', label: '工具/命令' },
    { id: 'files', label: '文件路径' },
  ];

  const basketHtml = state.basket.length
    ? `
      <div class="basket">
        <div class="basket-top">
          <span><b>记忆挂载篮</b>（已收集 ${state.basket.length} 条历史片段）</span>
          <div class="card-actions">
            <button class="btn btn-sm btn-primary" id="attachBasketBtn">${canAttach ? '📌 一键挂载全部到当前对话' : '📋 复制全部 Markdown'}</button>
            <button class="btn btn-sm" id="clearBasketBtn">清空</button>
          </div>
        </div>
        <div class="basket-chips">
          ${state.basket
            .map(
              (b, idx) =>
                `<span class="b-chip">${esc(b.title.slice(0, 24))} #${b.stepIndex ?? '概览'} <button data-rm-basket="${idx}">×</button></span>`
            )
            .join('')}
        </div>
      </div>
    `
    : '';

  let bodyHtml = '';
  if (!data) {
    bodyHtml = '<div class="empty">正在索引全部历史会话…</div>';
  } else if (state.query.trim()) {
    const results = data.results || [];
    bodyHtml = `
      <div class="section-title">
        <span>找到 <b>${data.matchedCount}</b> 条匹配（已索引 ${data.totalSessions} 个历史会话）</span>
        <span>${state.loading ? '搜索中…' : ''}</span>
      </div>
      ${
        results.length === 0
          ? '<div class="empty">没有找到匹配的历史记录，试试缩短关键词或切换筛选维度</div>'
          : results
              .map((r, i) => {
                const key = `${r.conversationId}:${r.stepIndex}:${i}`;
                const inBasket = state.basket.some((b) => b.key === key);
                const ex = state.excerpts.get(key);
                const filesHtml = (r.files || []).length
                  ? `<div class="files-row">${r.files
                      .map(
                        (f) =>
                          `<button class="file-chip" data-open-file="${esc(f)}" title="${esc(f)}">📄 ${esc(f.split('/').pop())}</button>`
                      )
                      .join('')}</div>`
                  : '';
                return `
                  <div class="card">
                    <div class="card-head">
                      <div class="card-title">${highlight(r.sessionTitle, state.query)}</div>
                      <div class="head-badges">
                        <span class="badge src-${esc(r.source || 'antigravity')}">${esc(sourceLabel(r.source))}</span>
                        <span class="badge role-${esc(r.role)}">${esc(roleLabel(r.role, r.toolName))}</span>
                      </div>
                    </div>
                    <div class="card-meta">
                      <span>Step #${r.stepIndex}</span>
                      <span>·</span>
                      <span>${esc(fmtDate(r.timestamp))}</span>
                      <span>·</span>
                      <span>${esc(r.model)}</span>
                    </div>
                    <div class="snippet">${highlight(r.snippet, state.query)}</div>
                    ${filesHtml}
                    <div class="card-actions">
                      <button class="btn btn-sm" data-expand="${esc(key)}" data-cid="${esc(r.conversationId)}" data-step="${r.stepIndex}">${ex ? '收起上下文' : '展开上下文'}</button>
                      <button class="btn btn-sm ${inBasket ? 'btn-ok' : ''}" data-pin="${esc(key)}" data-cid="${esc(r.conversationId)}" data-step="${r.stepIndex}" data-title="${esc(r.sessionTitle)}">${inBasket ? '✓ 已在记忆篮' : '+ 加入记忆篮'}</button>
                      <button class="btn btn-sm btn-primary" data-quick-attach="${esc(key)}" data-cid="${esc(r.conversationId)}" data-step="${r.stepIndex}" data-title="${esc(r.sessionTitle)}">${canAttach ? '📌 直接挂载' : '📋 复制片段'}</button>
                    </div>
                    ${renderExcerpt(ex, key)}
                  </div>
                `;
              })
              .join('')
      }
    `;
  } else {
    // Empty query: show hot files + recent sessions
    const hotFilesHtml = (data.hotFiles || []).length
      ? `
        <div class="card">
          <div class="section-title"><span>🔥 高频修改/讨论文件（点击按文件考古）</span></div>
          <div class="files-row">
            ${data.hotFiles
              .map(
                (f) =>
                  `<button class="file-chip" data-search-file="${esc(f.name)}" title="${esc(f.path)}">📄 ${esc(f.name)} (${f.sessionCount})</button>`
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    const recentHtml = (data.recentSessions || [])
      .map((s) => {
        const key = `session:${s.id}`;
        const ex = state.excerpts.get(key);
        return `
          <div class="card">
            <div class="card-head">
              <div class="card-title">${esc(s.title)}</div>
              <div class="head-badges">
                <span class="badge src-${esc(s.source || 'antigravity')}">${esc(sourceLabel(s.source))}</span>
                <span class="badge role-assistant">${s.turns} 轮</span>
              </div>
            </div>
            <div class="card-meta">
              <span>${esc(fmtDate(s.updatedAt))}</span>
              <span>·</span>
              <span>${esc(s.model)}</span>
              <span>·</span>
              <span>涉及 ${s.touchedFilesCount} 个文件</span>
            </div>
            ${
              s.touchedFiles?.length
                ? `<div class="files-row">${s.touchedFiles
                    .map(
                      (f) =>
                        `<button class="file-chip" data-open-file="${esc(f)}" title="${esc(f)}">📄 ${esc(f.split('/').pop())}</button>`
                    )
                    .join('')}</div>`
                : ''
            }
            <div class="card-actions">
              <button class="btn btn-sm" data-expand-session="${esc(key)}" data-cid="${esc(s.id)}">${ex ? '收起精华摘要' : '查看精华摘要'}</button>
              <button class="btn btn-sm btn-primary" data-quick-attach-session="${esc(key)}" data-cid="${esc(s.id)}" data-title="${esc(s.title)}">${canAttach ? '📌 挂载整段记忆' : '📋 复制摘要'}</button>
            </div>
            ${renderExcerpt(ex, key)}
          </div>
        `;
      })
      .join('');

    bodyHtml = `
      ${hotFilesHtml}
      <div class="section-title"><span>🕒 最近历史会话（共索引 ${data.totalSessions} 个）</span></div>
      ${recentHtml || '<div class="empty">暂无历史会话</div>'}
    `;
  }

  root.innerHTML = `
    <div class="search-box">
      <input class="search-input" id="searchInput" type="search" placeholder="搜索任意历史讨论、架构决策、命令、报错或文件名（支持空格多关键词）…" value="${esc(state.query)}" />
      <button class="btn btn-primary" id="searchBtn">${state.loading ? '…' : '搜索'}</button>
    </div>

    <div class="filters">
      <div class="pill-row">
        ${sources
          .map((s) => `<button class="pill ${state.source === s.id ? 'active' : ''}" data-source="${s.id}">${s.label}</button>`)
          .join('')}
      </div>
    </div>

    <div class="filters">
      <div class="pill-row">
        ${roles
          .map((r) => `<button class="pill ${state.role === r.id ? 'active' : ''}" data-role="${r.id}">${r.label}</button>`)
          .join('')}
      </div>
      <select class="select-sm" id="daysSelect">
        <option value="0" ${state.days === 0 ? 'selected' : ''}>全部时间</option>
        <option value="7" ${state.days === 7 ? 'selected' : ''}>最近 7 天</option>
        <option value="30" ${state.days === 30 ? 'selected' : ''}>最近 30 天</option>
      </select>
    </div>

    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
    ${basketHtml}
    ${bodyHtml}
  `;

  bindEvents();
}

function bindEvents() {
  const input = document.getElementById('searchInput');
  if (input) {
    input.addEventListener('input', (e) => {
      state.query = e.target.value;
      if (state.debounceTimer) clearTimeout(state.debounceTimer);
      state.debounceTimer = setTimeout(() => runSearch(), 280);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (state.debounceTimer) clearTimeout(state.debounceTimer);
        runSearch();
      }
    });
  }

  const searchBtn = document.getElementById('searchBtn');
  if (searchBtn) searchBtn.addEventListener('click', () => runSearch());

  document.querySelectorAll('[data-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.source = btn.getAttribute('data-source');
      runSearch();
    });
  });

  document.querySelectorAll('[data-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.role = btn.getAttribute('data-role');
      runSearch();
    });
  });

  const daysSel = document.getElementById('daysSelect');
  if (daysSel) {
    daysSel.addEventListener('change', (e) => {
      state.days = Number(e.target.value || 0);
      runSearch();
    });
  }

  document.querySelectorAll('[data-search-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.query = btn.getAttribute('data-search-file');
      state.role = 'files';
      runSearch();
    });
  });

  document.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFileInAuxPane(btn.getAttribute('data-open-file')));
  });

  document.querySelectorAll('[data-expand]').forEach((btn) => {
    btn.addEventListener('click', () => {
      fetchExcerpt(btn.getAttribute('data-cid'), Number(btn.getAttribute('data-step')), btn.getAttribute('data-expand'));
    });
  });

  document.querySelectorAll('[data-expand-session]').forEach((btn) => {
    btn.addEventListener('click', () => {
      fetchExcerpt(btn.getAttribute('data-cid'), null, btn.getAttribute('data-expand-session'));
    });
  });

  document.querySelectorAll('[data-pin]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-pin');
      const existing = state.basket.findIndex((b) => b.key === key);
      if (existing !== -1) {
        state.basket.splice(existing, 1);
        render();
        return;
      }
      const ex = await getOrFetchMarkdown(btn.getAttribute('data-cid'), Number(btn.getAttribute('data-step')), key);
      if (ex) {
        state.basket.push({
          key,
          title: btn.getAttribute('data-title') || ex.sessionTitle,
          stepIndex: Number(btn.getAttribute('data-step')),
          markdown: ex.markdown,
        });
        render();
      }
    });
  });

  document.querySelectorAll('[data-quick-attach]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-quick-attach');
      const ex = await getOrFetchMarkdown(btn.getAttribute('data-cid'), Number(btn.getAttribute('data-step')), key);
      if (ex) attachMarkdownToChat(ex.markdown, btn.getAttribute('data-title') || ex.sessionTitle);
    });
  });

  document.querySelectorAll('[data-quick-attach-session]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-quick-attach-session');
      const ex = await getOrFetchMarkdown(btn.getAttribute('data-cid'), null, key);
      if (ex) attachMarkdownToChat(ex.markdown, btn.getAttribute('data-title') || ex.sessionTitle);
    });
  });

  document.querySelectorAll('[data-attach-excerpt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = state.excerpts.get(btn.getAttribute('data-attach-excerpt'));
      if (ex) attachMarkdownToChat(ex.markdown, ex.sessionTitle);
    });
  });

  document.querySelectorAll('[data-copy-excerpt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ex = state.excerpts.get(btn.getAttribute('data-copy-excerpt'));
      if (ex) {
        try {
          await navigator.clipboard.writeText(ex.markdown);
          showToast('已复制到剪贴板');
        } catch {
          showToast('复制失败，请使用直接挂载');
        }
      }
    });
  });

  document.querySelectorAll('[data-rm-basket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.basket.splice(Number(btn.getAttribute('data-rm-basket')), 1);
      render();
    });
  });

  const clearBasketBtn = document.getElementById('clearBasketBtn');
  if (clearBasketBtn) {
    clearBasketBtn.addEventListener('click', async () => {
      state.basket = [];
      if (state.caps?.updateModelContext) {
        try {
          await app.updateModelContext({ content: [] });
        } catch {}
      }
      render();
    });
  }

  const attachBasketBtn = document.getElementById('attachBasketBtn');
  if (attachBasketBtn) {
    attachBasketBtn.addEventListener('click', () => {
      const combined = state.basket.map((b) => b.markdown).join('\n\n---\n\n');
      attachMarkdownToChat(combined, `${state.basket.length} 条历史记忆`);
    });
  }
}

let hostDelivered = false;
let fallbackTimer = null;

app.ontoolinput = ({ arguments: args }) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  if (args?.query) state.query = args.query;
  if (args?.source) state.source = args.source;
  if (args?.role) state.role = args.role;
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  state.loading = false;
  if (result?.structuredContent) {
    state.data = result.structuredContent;
    state.query = state.data.query || '';
    state.source = state.data.source || 'all';
    state.role = state.data.role || 'all';
    state.days = state.data.days || 0;
  }
  render();
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  try {
    await app.connect();
    state.caps = app.getHostCapabilities() || {};
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.setAttribute('data-theme', ctx.theme);
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (!state.data && !hostDelivered) {
      fallbackTimer = setTimeout(() => {
        if (!state.data && !hostDelivered) runSearch();
      }, 450);
    }
  } catch (err) {
    showToast(`初始化失败: ${err?.message || err}`);
  }
}

init();
