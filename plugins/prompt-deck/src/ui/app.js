import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Prompt Deck', version: '1.0.0' }, {});

const state = {
  deck: { cards: [] },
  mined: { items: [], scanMs: 0 },
  caps: {},
  tab: 'deck', // 'deck' | 'mine'
  query: '',
  category: 'ALL',
  selectedId: null,
  editing: false,
  varValues: new Map(), // cardId -> { key: val }
  toast: '',
  toastTimer: null,
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg) {
  state.toast = msg;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { state.toast = ''; render(); }, 3200);
  render();
}

/**
 * Parse {{key}}, {{key:default}}, or {{key|opt1|opt2|opt3}}
 */
function parseVars(tpl) {
  const map = new Map();
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)(?:([:|])([^}]*))?\s*\}\}/g;
  let m;
  while ((m = re.exec(tpl || '')) !== null) {
    const key = m[1];
    if (map.has(key)) continue;
    if (m[2] === '|') {
      const options = (m[3] || '').split('|').map((x) => x.trim()).filter(Boolean);
      map.set(key, { key, kind: 'select', options, defVal: options[0] || '' });
    } else {
      map.set(key, { key, kind: 'text', options: [], defVal: m[3] ?? '' });
    }
  }
  return [...map.values()];
}

function renderTemplate(tpl, vals) {
  return String(tpl || '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)(?:([:|])([^}]*))?\s*\}\}/g, (_, key, sep, rest) => {
    const v = vals?.[key];
    if (v !== undefined && v !== '') return v;
    if (sep === '|') return (rest || '').split('|')[0]?.trim() || '';
    return rest !== undefined ? rest : `{{${key}}}`;
  });
}

function getCard(id = state.selectedId) {
  return (state.deck.cards || []).find((c) => c.id === id) || null;
}

function getVals(card) {
  if (!state.varValues.has(card.id)) state.varValues.set(card.id, {});
  return state.varValues.get(card.id);
}

// Direct DOM text patch (< 0.1ms, preserves cursor focus!)
function patchLivePreview(card) {
  const pre = document.getElementById('livePreview');
  if (pre && card) pre.textContent = renderTemplate(card.template, getVals(card));
}

async function fetchDeck() {
  const res = await app.callServerTool({ name: 'app_get_deck', arguments: {} });
  if (res?.structuredContent?.ok) {
    state.deck = res.structuredContent.deck;
    state.mined = res.structuredContent.mined;
    render();
  }
}

async function firePrompt(mode) {
  const card = getCard();
  if (!card) return;
  const text = renderTemplate(card.template, getVals(card)).trim();
  if (!text) return;

  // Fire & forget usage counter update
  app.callServerTool({ name: 'app_record_use', arguments: { id: card.id } })
    .then((r) => { if (r?.structuredContent?.deck) state.deck = r.structuredContent.deck; })
    .catch(() => {});

  if (mode === 'copy' || (!state.caps?.message && !state.caps?.updateModelContext)) {
    await navigator.clipboard.writeText(text).catch(() => {});
    showToast(`已复制「${card.title}」到剪贴板`);
    return;
  }
  if (mode === 'attach' && state.caps?.updateModelContext) {
    await app.updateModelContext({ content: [{ type: 'text', text }] });
    showToast(`已将「${card.title}」挂载到对话框上下文`);
    return;
  }
  if (mode === 'bg' && state.caps?.message) {
    const res = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
      _meta: { 'com.google.antigravity/message': { target: 'new' } },
    });
    const cid = res?._meta?.['com.google.antigravity/message']?.conversationId;
    showToast(cid ? `已派发后台会话 (${cid.slice(0, 8)}) 执行「${card.title}」` : `已后台派发「${card.title}」`);
    return;
  }
  if (state.caps?.message) {
    await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
    showToast(`已发送「${card.title}」到当前对话`);
  }
}

function renderDrawer() {
  const card = getCard();
  if (!card) return '';

  if (state.editing) {
    return `
      <div class="drawer">
        <div class="topbar">
          <strong>${card.id ? '编辑提示词卡片' : '新建提示词卡片'}</strong>
          <div style="display:flex;gap:5px">
            <button class="btn btn-sm btn-primary" data-act="save-card">保存</button>
            <button class="btn btn-sm" data-act="cancel-edit">取消</button>
          </div>
        </div>
        <div class="vars-grid">
          <div class="field"><label>标题</label><input id="edTitle" value="${esc(card.title)}" /></div>
          <div class="field"><label>图标 Emoji</label><input id="edIcon" value="${esc(card.icon)}" /></div>
          <div class="field"><label>分类</label><input id="edCat" value="${esc(card.category)}" /></div>
          <div class="field"><label>强调色</label><input id="edColor" type="color" value="${esc(card.color || '#8b5cf6')}" style="height:32px;padding:2px" /></div>
        </div>
        <div class="field">
          <label>模板内容（支持 {{变量:默认值}} 或下拉 {{变量|选项A|选项B}}）</label>
          <textarea id="edTpl">${esc(card.template)}</textarea>
        </div>
      </div>
    `;
  }

  const vars = parseVars(card.template);
  const vals = getVals(card);
  const preview = renderTemplate(card.template, vals);
  const canMsg = Boolean(state.caps?.message);
  const canCtx = Boolean(state.caps?.updateModelContext);

  return `
    <div class="drawer" style="border-color:${esc(card.color || '#8b5cf6')}">
      <div class="topbar">
        <div style="display:flex;align-items:center;gap:7px">
          <span style="font-size:18px">${esc(card.icon)}</span>
          <strong style="font-size:14px">${esc(card.title)}</strong>
          <span class="tile-cat">${esc(card.category)}</span>
        </div>
        <div style="display:flex;gap:5px">
          <button class="btn btn-sm" data-act="toggle-pin" data-id="${esc(card.id)}">${card.pinned ? '★ 已置顶' : '☆ 置顶'}</button>
          <button class="btn btn-sm" data-act="edit-card">✎ 编辑</button>
          <button class="btn btn-sm btn-danger" data-act="del-card" data-id="${esc(card.id)}">🗑</button>
          <button class="btn btn-sm" data-act="close-drawer">✕</button>
        </div>
      </div>
      ${vars.length ? `
        <div class="vars-grid">
          ${vars.map((v) => v.kind === 'select'
            ? `<div class="field"><label>${esc(v.key)}</label><select data-vkey="${esc(v.key)}">${v.options.map((o) => `<option value="${esc(o)}" ${(vals[v.key] ?? v.defVal) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`
            : `<div class="field"><label>${esc(v.key)}</label><input data-vkey="${esc(v.key)}" value="${esc(vals[v.key] ?? v.defVal)}" placeholder="${esc(v.defVal || v.key)}" /></div>`
          ).join('')}
        </div>
      ` : ''}
      <pre class="preview" id="livePreview">${esc(preview)}</pre>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${canMsg ? `<button class="btn btn-primary" data-act="fire" data-mode="send">🚀 发送到当前对话</button>` : ''}
        ${canCtx ? `<button class="btn btn-sky" data-act="fire" data-mode="attach">📌 挂载为上下文</button>` : ''}
        ${canMsg ? `<button class="btn" data-act="fire" data-mode="bg">⚡ 后台新会话执行</button>` : ''}
        <button class="btn" data-act="fire" data-mode="copy">📋 复制</button>
      </div>
    </div>
  `;
}

function renderDeckTab() {
  const all = state.deck.cards || [];
  const cats = ['ALL', ...new Set(all.map((c) => c.category))];
  const q = state.query.trim().toLowerCase();
  const visible = all
    .filter((c) => {
      if (state.category !== 'ALL' && c.category !== state.category) return false;
      if (!q) return true;
      return `${c.title} ${c.category} ${c.template}`.toLowerCase().includes(q);
    })
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.uses || 0) - (a.uses || 0));

  return `
    <div class="topbar">
      <input class="search" id="deckSearch" value="${esc(state.query)}" placeholder="搜索提示词卡片…" />
      <div class="seg">
        ${cats.map((c) => `<button class="${state.category === c ? 'active' : ''}" data-act="cat" data-val="${esc(c)}">${c === 'ALL' ? '全部' : esc(c)}</button>`).join('')}
      </div>
      <button class="btn btn-primary" data-act="new-card">+ 新建卡片</button>
    </div>
    ${renderDrawer()}
    <div class="deck-grid">
      ${visible.map((c) => {
        const varCount = parseVars(c.template).length;
        return `
          <div class="tile ${state.selectedId === c.id ? 'selected' : ''}" style="--tile-accent:${esc(c.color || '#8b5cf6')}" data-act="pick" data-id="${esc(c.id)}">
            <div class="tile-top">
              <span class="tile-icon">${esc(c.icon)}</span>
              <span class="tile-cat">${c.pinned ? '★ ' : ''}${esc(c.category)}</span>
            </div>
            <div class="tile-title">${esc(c.title)}</div>
            <div class="tile-desc">${esc(c.template.replace(/\s+/g, ' '))}</div>
            <div class="tile-foot">
              <span>${varCount ? `${varCount} 变量` : '直接发送'}</span>
              <span>用过 ${c.uses || 0} 次</span>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderMineTab() {
  const items = state.mined.items || [];
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:var(--muted)">
      <span>从最近 30 个历史会话中自动挖掘的高价值指令</span>
      <span style="font-family:var(--mono)">扫描耗时 ${state.mined.scanMs}ms</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:8px">
      ${items.length ? items.map((it, i) => `
        <div class="mine-card">
          <div class="topbar">
            <span style="font-size:11px;color:var(--muted);font-family:var(--mono)">出现 ${it.count} 次 · ${it.chars} 字</span>
            <button class="btn btn-sm btn-primary" data-act="import-mine" data-idx="${i}">+ 收藏为卡片</button>
          </div>
          <div class="mine-text">${esc(it.text)}</div>
        </div>
      `).join('') : '<div class="empty">暂无可挖掘的历史长指令</div>'}
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = `
    <div class="topbar">
      <div class="seg">
        <button class="${state.tab === 'deck' ? 'active' : ''}" data-act="tab" data-val="deck">🎛️ 弹药库 (${(state.deck.cards || []).length})</button>
        <button class="${state.tab === 'mine' ? 'active' : ''}" data-act="tab" data-val="mine">✨ 历史挖掘 (${(state.mined.items || []).length})</button>
      </div>
      <button class="btn btn-sm" data-act="refresh">↻ 刷新</button>
    </div>
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
    ${state.tab === 'deck' ? renderDeckTab() : renderMineTab()}
  `;
}

// Single delegated listener
document.getElementById('root').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.getAttribute('data-act');

  if (act === 'tab') { state.tab = el.getAttribute('data-val'); render(); }
  else if (act === 'cat') { state.category = el.getAttribute('data-val'); render(); }
  else if (act === 'refresh') { await fetchDeck(); showToast('已刷新'); }
  else if (act === 'pick') {
    const id = el.getAttribute('data-id');
    state.selectedId = state.selectedId === id ? null : id;
    state.editing = false;
    render();
  }
  else if (act === 'close-drawer') { state.selectedId = null; state.editing = false; render(); }
  else if (act === 'edit-card') { state.editing = true; render(); }
  else if (act === 'cancel-edit') { state.editing = false; render(); }
  else if (act === 'new-card') {
    const res = await app.callServerTool({
      name: 'app_save_card',
      arguments: { card: { title: '新建提示词模板', icon: '⚡', category: 'Custom', color: '#8b5cf6', template: '请帮我处理 {{target:目标内容}}，要求：{{style|简洁|详尽}}。' } },
    });
    if (res?.structuredContent?.ok) {
      state.deck = res.structuredContent.deck;
      state.selectedId = res.structuredContent.card.id;
      state.editing = true;
      render();
    }
  } else if (act === 'save-card') {
    const card = getCard();
    if (!card) return;
    const res = await app.callServerTool({
      name: 'app_save_card',
      arguments: {
        card: {
          id: card.id,
          title: document.getElementById('edTitle')?.value?.trim() || card.title,
          icon: document.getElementById('edIcon')?.value?.trim() || '✨',
          category: document.getElementById('edCat')?.value?.trim() || 'Custom',
          color: document.getElementById('edColor')?.value || '#8b5cf6',
          template: document.getElementById('edTpl')?.value || '',
        },
      },
    });
    if (res?.structuredContent?.ok) {
      state.deck = res.structuredContent.deck;
      state.editing = false;
      showToast('卡片已保存');
    }
  } else if (act === 'toggle-pin') {
    const card = getCard(el.getAttribute('data-id'));
    if (!card) return;
    const res = await app.callServerTool({ name: 'app_save_card', arguments: { card: { id: card.id, pinned: !card.pinned } } });
    if (res?.structuredContent?.ok) { state.deck = res.structuredContent.deck; render(); }
  } else if (act === 'del-card') {
    const id = el.getAttribute('data-id');
    const res = await app.callServerTool({ name: 'app_delete_card', arguments: { id } });
    if (res?.structuredContent?.ok) {
      state.deck = res.structuredContent.deck;
      if (state.selectedId === id) state.selectedId = null;
      render();
    }
  } else if (act === 'fire') {
    await firePrompt(el.getAttribute('data-mode'));
  } else if (act === 'import-mine') {
    const item = state.mined.items[Number(el.getAttribute('data-idx'))];
    if (!item) return;
    const res = await app.callServerTool({
      name: 'app_save_card',
      arguments: { card: { title: item.text.replace(/\s+/g, ' ').slice(0, 26), icon: '💎', category: 'Mined', color: '#0ea5e9', template: item.text } },
    });
    if (res?.structuredContent?.ok) {
      state.deck = res.structuredContent.deck;
      state.selectedId = res.structuredContent.card.id;
      state.tab = 'deck';
      state.editing = true;
      showToast('已收藏为卡片，可自由添加 {{变量}} 占位符');
    }
  }
});

document.getElementById('root').addEventListener('input', (e) => {
  if (e.target.hasAttribute('data-vkey')) {
    const card = getCard();
    if (!card) return;
    getVals(card)[e.target.getAttribute('data-vkey')] = e.target.value;
    patchLivePreview(card);
  } else if (e.target.id === 'deckSearch') {
    state.query = e.target.value;
    render();
    const inp = document.getElementById('deckSearch');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }
});

document.getElementById('root').addEventListener('change', (e) => {
  if (e.target.hasAttribute('data-vkey')) {
    const card = getCard();
    if (!card) return;
    getVals(card)[e.target.getAttribute('data-vkey')] = e.target.value;
    patchLivePreview(card);
  }
});

app.ontoolresult = (res) => {
  if (res?.structuredContent?.ok) {
    state.deck = res.structuredContent.deck;
    state.mined = res.structuredContent.mined || state.mined;
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  await app.connect();
  state.caps = app.getHostCapabilities() || {};
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state.deck.cards.length) await fetchDeck();
}

init();
