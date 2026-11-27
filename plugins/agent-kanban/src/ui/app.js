import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Agent Kanban', version: '1.0.0' }, {});

const COL_META = [
  { key: 'backlog', label: '待办 Backlog', color: '#f59e0b' },
  { key: 'doing', label: '进行中 Doing', color: '#38bdf8' },
  { key: 'review', label: '待验收 Review', color: '#a78bfa' },
  { key: 'done', label: '已完成 Done', color: '#10b981' },
];
const COL_KEYS = COL_META.map((c) => c.key);

const state = {
  board: null,
  caps: {},
  filterText: '',
  filterPriority: 'ALL',
  editingCard: null, // null | { id?, title, prompt, column, priority, tags, model }
  linkingCardId: null,
  autoRefresh: false,
  timerId: null,
  loading: false,
  busyCardId: null,
  dragCardId: null,
  toast: '',
  toastTimer: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTok(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

function showToast(msg) {
  state.toast = msg;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toast = '';
    render();
  }, 4000);
  render();
}

async function refreshBoard() {
  if (state.loading) return;
  state.loading = true;
  render();
  try {
    const res = await app.callServerTool({ name: 'app_get_board', arguments: {} });
    if (res?.structuredContent) {
      state.board = res.structuredContent;
    }
  } catch (err) {
    showToast(`刷新失败: ${err?.message || err}`);
  } finally {
    state.loading = false;
    render();
  }
}

async function saveCard(payload) {
  try {
    const res = await app.callServerTool({ name: 'app_upsert_card', arguments: payload });
    if (res?.structuredContent) {
      state.board = res.structuredContent;
      state.editingCard = null;
      state.linkingCardId = null;
      render();
    }
  } catch (err) {
    showToast(`保存失败: ${err?.message || err}`);
  }
}

async function removeCard(id) {
  try {
    const res = await app.callServerTool({ name: 'app_delete_card', arguments: { id } });
    if (res?.structuredContent) {
      state.board = res.structuredContent;
      render();
    }
  } catch (err) {
    showToast(`删除失败: ${err?.message || err}`);
  }
}

async function dispatchCard(card) {
  if (state.busyCardId) return;
  state.busyCardId = card.id;
  render();

  const fullPrompt = card.prompt?.trim()
    ? `【看板任务：${card.title}】\n\n${card.prompt.trim()}`
    : card.title;

  try {
    // Path 1: Native Antigravity MCP App background conversation launch (available in aux_pane)
    if (state.caps?.message) {
      const msgRes = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: fullPrompt }],
        _meta: { 'com.google.antigravity/message': { target: 'new' } },
      });
      if (!msgRes?.isError) {
        const newConvId = msgRes?._meta?.['com.google.antigravity/message']?.conversationId || null;
        await saveCard({
          id: card.id,
          column: 'doing',
          conversationId: newConvId || card.conversationId,
          dispatchedAt: new Date().toISOString(),
        });
        showToast(
          newConvId
            ? `已派发后台 Agent 会话 (${newConvId.slice(0, 8)})，卡片已移至「进行中」`
            : '已派发后台 Agent 执行，卡片已移至「进行中」'
        );
        return;
      }
    }

    // Path 2: Server-side ConversationService fallback (works in global full-page view when LS env is available)
    if (state.board?.serviceDispatchAvailable) {
      const res = await app.callServerTool({ name: 'app_dispatch_card', arguments: { id: card.id } });
      if (res?.structuredContent) {
        state.board = res.structuredContent;
        const dr = res.structuredContent.dispatchResult;
        if (dr?.ok) {
          showToast(`已通过后台服务创建会话 (${dr.conversationId.slice(0, 8)})，卡片已移至「进行中」`);
          return;
        }
        showToast(dr?.error || '派发失败');
        return;
      }
    }

    // Path 3: Graceful clipboard fallback
    try {
      await navigator.clipboard.writeText(fullPrompt);
      showToast('当前为全局视图，已复制任务指令到剪贴板；在右侧辅助栏打开看板支持一键后台派发！');
    } catch {
      showToast('请在右侧辅助栏打开 Agent Kanban 以支持一键后台派发会话');
    }
  } catch (err) {
    showToast(`派发失败: ${err?.message || err}`);
  } finally {
    state.busyCardId = null;
    render();
  }
}

function toggleAutoRefresh() {
  state.autoRefresh = !state.autoRefresh;
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  if (state.autoRefresh) {
    state.timerId = setInterval(() => {
      if (!state.loading && !state.editingCard) refreshBoard();
    }, 6000);
  }
  render();
}

function renderEditor() {
  const ed = state.editingCard;
  if (!ed) return '';
  return `
    <div class="editor-card">
      <div class="form-row">
        <div class="field" style="flex:2 1 220px">
          <label>任务标题</label>
          <input id="edTitle" placeholder="例如：实现回调协议重试与幂等校验" value="${esc(ed.title || '')}" />
        </div>
        <div class="field" style="flex:0 1 110px">
          <label>优先级</label>
          <select id="edPriority">
            ${['P0', 'P1', 'P2'].map((p) => `<option value="${p}" ${ed.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="flex:0 1 130px">
          <label>状态列</label>
          <select id="edColumn">
            ${COL_META.map((c) => `<option value="${c.key}" ${ed.column === c.key ? 'selected' : ''}>${c.label}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field">
        <label>给 Agent 的任务指令（点击「🚀 派发」时将直接发送给后台新会话）</label>
        <textarea id="edPrompt" placeholder="描述目标、涉及仓库/文件、验收标准…">${esc(ed.prompt || '')}</textarea>
      </div>
      <div class="form-row">
        <div class="field">
          <label>标签（逗号分隔）</label>
          <input id="edTags" placeholder="backend, refactor, migration" value="${esc((ed.tags || []).join(', '))}" />
        </div>
        <div class="field" style="flex:0 1 140px">
          <label>默认派发模型</label>
          <select id="edModel">
            <option value="" ${!ed.model ? 'selected' : ''}>默认</option>
            <option value="pro" ${ed.model === 'pro' ? 'selected' : ''}>Pro</option>
            <option value="flash" ${ed.model === 'flash' ? 'selected' : ''}>Flash</option>
            <option value="flash_lite" ${ed.model === 'flash_lite' ? 'selected' : ''}>Flash Lite</option>
          </select>
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="saveEdBtn">${ed.id ? '保存修改' : '创建卡片'}</button>
        <button class="btn" id="cancelEdBtn">取消</button>
      </div>
    </div>
  `;
}

function renderCard(card, recentConversations) {
  const colIdx = COL_KEYS.indexOf(card.column);
  const prevCol = colIdx > 0 ? COL_KEYS[colIdx - 1] : null;
  const nextCol = colIdx < COL_KEYS.length - 1 ? COL_KEYS[colIdx + 1] : null;
  const isBusy = state.busyCardId === card.id;

  let sessHtml = '';
  if (card.session) {
    const running = card.session.runState === 'RUN_STATE_RUNNING';
    sessHtml = `
      <div class="sess-box">
        <div class="sess-head">
          <span class="sess-state ${running ? 'running' : 'idle'}">${running ? '● Agent 执行中' : '✓ 会话空闲'}</span>
          <span class="sess-metrics">${card.session.turns} 轮 · ${fmtTok(card.session.totalTokens)} tok · ¥${card.session.estCostCny}</span>
        </div>
        <div style="color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(card.session.title)}">
          🔗 ${esc(card.session.title)} (${esc(card.session.conversationId.slice(0, 8))})
        </div>
        ${card.session.latestReply ? `<div class="sess-reply">${esc(card.session.latestReply)}</div>` : ''}
      </div>
    `;
  }

  let linkPickerHtml = '';
  if (state.linkingCardId === card.id) {
    const opts = [
      '<option value="">（取消关联会话）</option>',
      ...(recentConversations || []).map(
        (s) =>
          `<option value="${esc(s.id)}" ${card.conversationId === s.id ? 'selected' : ''}>${esc(s.title.slice(0, 34))} (${s.turns}轮)</option>`
      ),
    ].join('');
    linkPickerHtml = `
      <div class="link-picker">
        <select id="linkSelect-${esc(card.id)}">${opts}</select>
        <button class="btn btn-sm btn-primary" data-confirm-link="${esc(card.id)}">绑定</button>
        <button class="btn btn-sm" data-cancel-link>✕</button>
      </div>
    `;
  }

  return `
    <div class="card" draggable="true" data-card-id="${esc(card.id)}">
      <div class="card-top">
        <div class="card-title">${esc(card.title)}</div>
        <span class="prio prio-${esc(card.priority)}">${esc(card.priority)}</span>
      </div>
      ${card.prompt ? `<div class="card-prompt">${esc(card.prompt)}</div>` : ''}
      ${
        card.tags?.length
          ? `<div class="tags">${card.tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>`
          : ''
      }
      ${sessHtml}
      ${linkPickerHtml}
      <div class="card-foot">
        <div class="foot-group">
          ${prevCol ? `<button class="btn btn-sm" data-move="${esc(card.id)}" data-to="${prevCol}" title="移到上一列">←</button>` : ''}
          ${nextCol ? `<button class="btn btn-sm" data-move="${esc(card.id)}" data-to="${nextCol}" title="移到下一列">→</button>` : ''}
          <button class="btn btn-sm btn-primary" data-dispatch="${esc(card.id)}" ${isBusy ? 'disabled' : ''}>${isBusy ? '派发中…' : '🚀 派发'}</button>
        </div>
        <div class="foot-group">
          <button class="btn btn-sm" data-link="${esc(card.id)}" title="关联已有会话">🔗</button>
          <button class="btn btn-sm" data-edit="${esc(card.id)}" title="编辑">✎</button>
          <button class="btn btn-sm btn-danger" data-del="${esc(card.id)}" title="删除">🗑</button>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  const board = state.board;
  if (!board) {
    root.innerHTML = '<div class="empty-col">正在加载 Agent Kanban…</div>';
    return;
  }

  const q = state.filterText.trim().toLowerCase();
  const visibleCards = (board.cards || []).filter((c) => {
    if (state.filterPriority !== 'ALL' && c.priority !== state.filterPriority) return false;
    if (!q) return true;
    const hay = `${c.title} ${c.prompt} ${(c.tags || []).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  const colsHtml = COL_META.map((col) => {
    const cards = visibleCards.filter((c) => c.column === col.key);
    return `
      <div class="col" data-col-drop="${col.key}">
        <div class="col-head">
          <div class="col-title">
            <span class="col-dot" style="background:${col.color}"></span>
            <span>${col.label}</span>
          </div>
          <div class="actions">
            <span class="col-count">${cards.length}</span>
            <button class="btn btn-sm" data-new-in="${col.key}" title="在此列新建">+</button>
          </div>
        </div>
        ${
          cards.length
            ? cards.map((c) => renderCard(c, board.recentConversations)).join('')
            : '<div class="empty-col">拖拽卡片到此或点 + 新建</div>'
        }
      </div>
    `;
  }).join('');

  root.innerHTML = `
    <div class="topbar">
      <div class="title-block">
        <h2>Agent Kanban</h2>
        <span class="stat-pill">共 ${(board.cards || []).length} 张卡片</span>
        ${board.runningAgents > 0 ? `<span class="stat-pill running">● ${board.runningAgents} 个 Agent 运行中</span>` : ''}
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="newCardBtn">+ 新建任务</button>
        <button class="btn ${state.autoRefresh ? 'active' : ''}" id="autoBtn" title="每 6 秒同步关联会话状态">⚡ 实时</button>
        <button class="btn" id="refreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? '…' : '↻ 刷新'}</button>
      </div>
    </div>

    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
    ${renderEditor()}

    <div class="filter-bar">
      <input class="filter-input" id="filterInput" placeholder="按标题、指令或标签筛选卡片…" value="${esc(state.filterText)}" />
      ${['ALL', 'P0', 'P1', 'P2']
        .map(
          (p) =>
            `<button class="btn btn-sm ${state.filterPriority === p ? 'active' : ''}" data-fprio="${p}">${p === 'ALL' ? '全部优先级' : p}</button>`
        )
        .join('')}
    </div>

    <div class="board">${colsHtml}</div>
  `;

  bindEvents();
}

function bindEvents() {
  const newBtn = document.getElementById('newCardBtn');
  if (newBtn) {
    newBtn.addEventListener('click', () => {
      state.editingCard = { title: '', prompt: '', column: 'backlog', priority: 'P1', tags: [], model: '' };
      render();
    });
  }

  document.querySelectorAll('[data-new-in]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingCard = {
        title: '',
        prompt: '',
        column: btn.getAttribute('data-new-in'),
        priority: 'P1',
        tags: [],
        model: '',
      };
      render();
    });
  });

  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => refreshBoard());

  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) autoBtn.addEventListener('click', toggleAutoRefresh);

  const filterInput = document.getElementById('filterInput');
  if (filterInput) {
    filterInput.addEventListener('input', (e) => {
      state.filterText = e.target.value;
      render();
    });
  }

  document.querySelectorAll('[data-fprio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterPriority = btn.getAttribute('data-fprio');
      render();
    });
  });

  const cancelEdBtn = document.getElementById('cancelEdBtn');
  if (cancelEdBtn) {
    cancelEdBtn.addEventListener('click', () => {
      state.editingCard = null;
      render();
    });
  }

  const saveEdBtn = document.getElementById('saveEdBtn');
  if (saveEdBtn && state.editingCard) {
    saveEdBtn.addEventListener('click', () => {
      const title = document.getElementById('edTitle')?.value?.trim();
      if (!title) {
        showToast('请先填写任务标题');
        return;
      }
      const prompt = document.getElementById('edPrompt')?.value || '';
      const column = document.getElementById('edColumn')?.value || 'backlog';
      const priority = document.getElementById('edPriority')?.value || 'P1';
      const tagsRaw = document.getElementById('edTags')?.value || '';
      const tags = tagsRaw
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const model = document.getElementById('edModel')?.value || '';
      saveCard({
        id: state.editingCard.id,
        title,
        prompt,
        column,
        priority,
        tags,
        model,
      });
    });
  }

  document.querySelectorAll('[data-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveCard({ id: btn.getAttribute('data-move'), column: btn.getAttribute('data-to') });
    });
  });

  document.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit');
      const card = (state.board?.cards || []).find((c) => c.id === id);
      if (card) {
        state.editingCard = { ...card };
        render();
      }
    });
  });

  document.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => removeCard(btn.getAttribute('data-del')));
  });

  document.querySelectorAll('[data-dispatch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-dispatch');
      const card = (state.board?.cards || []).find((c) => c.id === id);
      if (card) dispatchCard(card);
    });
  });

  document.querySelectorAll('[data-link]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-link');
      state.linkingCardId = state.linkingCardId === id ? null : id;
      render();
    });
  });

  document.querySelectorAll('[data-cancel-link]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.linkingCardId = null;
      render();
    });
  });

  document.querySelectorAll('[data-confirm-link]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-confirm-link');
      const sel = document.getElementById(`linkSelect-${id}`);
      const val = sel ? sel.value : '';
      saveCard({ id, conversationId: val || null });
    });
  });

  // Drag & Drop between columns
  document.querySelectorAll('[data-card-id]').forEach((el) => {
    el.addEventListener('dragstart', () => {
      state.dragCardId = el.getAttribute('data-card-id');
    });
    el.addEventListener('dragend', () => {
      state.dragCardId = null;
      document.querySelectorAll('.col.drag-over').forEach((c) => c.classList.remove('drag-over'));
    });
  });

  document.querySelectorAll('[data-col-drop]').forEach((colEl) => {
    colEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      colEl.classList.add('drag-over');
    });
    colEl.addEventListener('dragleave', () => colEl.classList.remove('drag-over'));
    colEl.addEventListener('drop', (e) => {
      e.preventDefault();
      colEl.classList.remove('drag-over');
      const targetCol = colEl.getAttribute('data-col-drop');
      if (state.dragCardId && targetCol) {
        saveCard({ id: state.dragCardId, column: targetCol });
      }
      state.dragCardId = null;
    });
  });
}

let hostDelivered = false;
let fallbackTimer = null;

app.ontoolinput = () => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  state.loading = false;
  if (result?.structuredContent) {
    state.board = result.structuredContent;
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
    if (!state.board && !hostDelivered) {
      fallbackTimer = setTimeout(() => {
        if (!state.board && !hostDelivered) refreshBoard();
      }, 450);
    }
  } catch (err) {
    showToast(`初始化失败: ${err?.message || err}`);
  }
}

init();
