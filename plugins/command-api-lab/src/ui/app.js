import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Command & API Lab', version: '1.0.0' }, {});

const state = {
  lab: { cards: [] },
  harvested: { items: [], scanMs: 0 },
  caps: {},
  tab: 'workbench', // 'workbench' | 'harvest'
  selectedId: null,
  editing: false,
  running: false,
  varsByCard: new Map(), // cardId -> { key: val }
  diffData: null,
  harvestFilter: 'all', // 'all' | 'http' | 'cli'
  harvestQuery: '',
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

function extractVars(card) {
  const src = `${card.url || ''}\n${card.headers || ''}\n${card.body || ''}\n${card.command || ''}\n${card.cwd || ''}`;
  const found = new Map();
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*))?\s*\}\}/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (!found.has(m[1])) found.set(m[1], m[2] ?? '');
  }
  return [...found.entries()].map(([key, defVal]) => ({ key, defVal }));
}

function interpolateClient(str, vars) {
  return String(str || '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)(?::([^}]*))?\s*\}\}/g, (_, k, defVal) => {
    const v = vars?.[k];
    if (v !== undefined && v !== '') return v;
    return defVal !== undefined ? defVal : `{{${k}}}`;
  });
}

function getSelectedCard() {
  const cards = state.lab.cards || [];
  if (!cards.length) return null;
  return cards.find((c) => c.id === state.selectedId) || cards[0];
}

function getCardVars(card) {
  if (!card) return {};
  if (!state.varsByCard.has(card.id)) state.varsByCard.set(card.id, {});
  return state.varsByCard.get(card.id);
}

// Targeted <0.1ms DOM update for live variable preview (zero focus loss!)
function updateLivePreviewOnly(card) {
  const el = document.getElementById('liveCmdPreview');
  if (!el || !card) return;
  const vars = getCardVars(card);
  el.textContent = card.kind === 'http'
    ? `${card.method} ${interpolateClient(card.url, vars)}`
    : interpolateClient(card.command, vars);
}

async function fetchAll() {
  const res = await app.callServerTool({ name: 'app_get_lab', arguments: { harvest: true } });
  if (res?.structuredContent?.ok) {
    state.lab = res.structuredContent.lab;
    state.harvested = res.structuredContent.harvested;
    if (!state.selectedId && state.lab.cards[0]) state.selectedId = state.lab.cards[0].id;
    render();
  }
}

async function runCurrentCard() {
  const card = getSelectedCard();
  if (!card || state.running) return;
  state.running = true;
  state.diffData = null;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_run_card',
      arguments: { id: card.id, vars: getCardVars(card) },
    });
    if (res?.structuredContent?.lab) {
      state.lab = res.structuredContent.lab;
    }
  } catch (err) {
    showToast(`执行失败: ${err?.message || err}`);
  } finally {
    state.running = false;
    render();
  }
}

async function toggleDiffLatest() {
  const card = getSelectedCard();
  if (!card || (card.runs || []).length < 2) return;
  if (state.diffData) {
    state.diffData = null;
    render();
    return;
  }
  const res = await app.callServerTool({
    name: 'app_diff_runs',
    arguments: { card_id: card.id, prev_run_id: card.runs[1].id, next_run_id: card.runs[0].id },
  });
  if (res?.structuredContent?.ok) {
    state.diffData = res.structuredContent.diff;
    render();
  }
}

async function sendRunToAgent(askFix) {
  const card = getSelectedCard();
  const latest = card?.runs?.[0];
  if (!card || !latest) return;
  const md = [
    `### Command & API Lab 执行结果：${card.name}`,
    `- 目标: \`${latest.target}\``,
    `- 状态: \`${latest.statusText}\` (${latest.durationMs}ms)`,
    latest.error ? `- 错误: ${latest.error}` : '',
    '',
    '```',
    (latest.output || latest.error || '').slice(0, 6000),
    '```',
  ].filter(Boolean).join('\n');

  if (!state.caps?.updateModelContext && !state.caps?.message) {
    await navigator.clipboard.writeText(md).catch(() => {});
    showToast('已复制执行结果到剪贴板');
    return;
  }
  if (state.caps?.updateModelContext) {
    await app.updateModelContext({ content: [{ type: 'text', text: md }] });
  }
  if (askFix && state.caps?.message) {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: `请帮我分析 Command & API Lab 中「${card.name}」的返回结果/报错，并给出修复或排查建议。` }],
    });
    showToast('已发送给当前 Agent 排查！');
  } else {
    showToast('已挂载结果到当前对话框上下文！');
  }
}

function renderWorkbench() {
  const cards = state.lab.cards || [];
  const active = getSelectedCard();
  const varsDef = active ? extractVars(active) : [];
  const curVars = active ? getCardVars(active) : {};
  const latestRun = active?.runs?.[0] || null;
  const canDiff = active && (active.runs || []).length >= 2;

  const listHtml = cards.map((c) => {
    const r = c.runs?.[0];
    return `
      <div class="card-item ${active?.id === c.id ? 'active' : ''}" data-action="select" data-id="${esc(c.id)}">
        <div class="card-row">
          <span class="mbadge m-${esc(c.method)}">${esc(c.method)}</span>
          <span class="card-name" style="flex:1">${esc(c.name)}</span>
          ${r ? `<span style="font-family:var(--mono);font-size:10px;color:${r.ok ? '#34d399' : '#fb7185'}">${r.durationMs}ms</span>` : ''}
        </div>
        <div class="card-sub">${esc(c.kind === 'http' ? c.url : c.command)}</div>
      </div>
    `;
  }).join('');

  let detailHtml = '<div class="empty">点击左侧卡片或右上角「+ 新建」开始实验</div>';
  if (active && state.editing) {
    detailHtml = `
      <div class="row">
        <div class="field" style="flex:2 1 180px"><label>卡片名称</label><input id="fName" value="${esc(active.name)}" /></div>
        <div class="field" style="flex:0 1 100px"><label>类型</label>
          <select id="fKind">
            <option value="http" ${active.kind === 'http' ? 'selected' : ''}>HTTP API</option>
            <option value="cli" ${active.kind === 'cli' ? 'selected' : ''}>CLI 命令</option>
          </select>
        </div>
        <div class="field" style="flex:0 1 95px"><label>Method</label>
          <select id="fMethod">
            ${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => `<option value="${m}" ${active.method === m ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field"><label>URL（支持 {{var:默认值}}）</label><input id="fUrl" value="${esc(active.url)}" placeholder="https://api.example.com/v1/{{id:123}}" /></div>
      <div class="field"><label>Headers（每行 Key: Value）</label><textarea id="fHeaders" style="min-height:48px">${esc(active.headers)}</textarea></div>
      <div class="field"><label>Request Body (JSON)</label><textarea id="fBody">${esc(active.body)}</textarea></div>
      <div class="field"><label>CLI Command（CLI 类型生效，支持 {{var:默认值}}）</label><textarea id="fCmd">${esc(active.command)}</textarea></div>
      <div class="field"><label>工作目录 cwd（可选）</label><input id="fCwd" value="${esc(active.cwd)}" placeholder="留空默认主目录" /></div>
      <div class="row">
        <button class="btn btn-primary" data-action="save-edit">保存卡片</button>
        <button class="btn" data-action="cancel-edit">取消</button>
      </div>
    `;
  } else if (active) {
    const preview = active.kind === 'http'
      ? `${active.method} ${interpolateClient(active.url, curVars)}`
      : interpolateClient(active.command, curVars);

    const varsHtml = varsDef.length
      ? `<div class="vars-box">${varsDef.map((v) => `
          <div class="field">
            <label>{{${esc(v.key)}}}</label>
            <input data-var-key="${esc(v.key)}" value="${esc(curVars[v.key] ?? v.defVal)}" placeholder="${esc(v.defVal || v.key)}" />
          </div>
        `).join('')}</div>`
      : '';

    let respHtml = '<div class="empty" style="padding:16px">点击「▶ 执行」查看实时返回与耗时</div>';
    if (latestRun) {
      const bodyContent = state.diffData
        ? state.diffData.lines.map((l) => `<div class="d-${l.t}">${l.t === 'add' ? '+ ' : l.t === 'del' ? '- ' : '  '}${esc(l.v)}</div>`).join('')
        : esc(latestRun.output || latestRun.error || '(空输出)');

      respHtml = `
        <div class="topbar">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="${latestRun.ok ? 'status-ok' : 'status-err'}">${esc(latestRun.statusText)}</span>
            <span style="font-family:var(--mono);font-size:11.5px;color:var(--muted)">${latestRun.durationMs}ms · ${(latestRun.sizeBytes / 1024).toFixed(1)} KiB</span>
            ${state.diffData ? `<span style="font-family:var(--mono);font-size:11px;color:#34d399">+${state.diffData.added}</span><span style="font-family:var(--mono);font-size:11px;color:#fb7185">-${state.diffData.removed}</span>` : ''}
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap">
            ${canDiff ? `<button class="btn btn-sm ${state.diffData ? 'btn-warn' : ''}" data-action="diff-runs">${state.diffData ? '查看原始返回' : '⚡ Diff 对比上次'}</button>` : ''}
            <button class="btn btn-sm" data-action="attach-run">📌 挂载给 Agent</button>
            <button class="btn btn-sm btn-warn" data-action="fix-run">🚀 让 Agent 排查</button>
          </div>
        </div>
        <div class="resp-box">${bodyContent}</div>
      `;
    }

    detailHtml = `
      <div class="topbar">
        <div style="display:flex;align-items:center;gap:7px;min-width:0">
          <span class="mbadge m-${esc(active.method)}">${esc(active.method)}</span>
          <strong style="font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(active.name)}</strong>
        </div>
        <div style="display:flex;gap:5px">
          <button class="btn btn-primary" data-action="run" ${state.running ? 'disabled' : ''}>${state.running ? '执行中…' : '▶ 执行'}</button>
          <button class="btn btn-sm" data-action="edit">✎ 编辑</button>
          <button class="btn btn-sm btn-danger" data-action="delete" data-id="${esc(active.id)}">🗑</button>
        </div>
      </div>
      ${varsHtml}
      <div class="preview-bar" id="liveCmdPreview">${esc(preview)}</div>
      ${respHtml}
    `;
  }

  return `
    <div class="layout">
      <div class="panel">
        <div class="topbar">
          <span style="font-size:11.5px;font-weight:700;color:var(--muted)">已保存 (${cards.length})</span>
          <button class="btn btn-sm btn-primary" data-action="new-card">+ 新建</button>
        </div>
        <div class="list-col">${listHtml || '<div class="empty">暂无卡片</div>'}</div>
      </div>
      <div class="panel">${detailHtml}</div>
    </div>
  `;
}

function renderHarvest() {
  const q = state.harvestQuery.trim().toLowerCase();
  const items = (state.harvested.items || []).filter((it) => {
    if (state.harvestFilter !== 'all' && it.kind !== state.harvestFilter) return false;
    if (q && !it.command.toLowerCase().includes(q) && !(it.summary || '').toLowerCase().includes(q)) return false;
    return true;
  });

  return `
    <div class="panel">
      <div class="topbar">
        <div style="display:flex;gap:6px;align-items:center;flex:1;flex-wrap:wrap">
          <input id="harvestSearch" value="${esc(state.harvestQuery)}" placeholder="过滤历史提取的 curl / CLI 命令…" style="flex:1 1 180px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:5px 9px;font-size:12px" />
          <div class="seg">
            ${[['all', '全部'], ['http', 'HTTP / curl'], ['cli', 'CLI 命令']].map(([k, l]) => `<button class="${state.harvestFilter === k ? 'active' : ''}" data-action="hfilter" data-val="${k}">${l}</button>`).join('')}
          </div>
        </div>
        <span style="font-size:11px;color:var(--dim);font-family:var(--mono)">扫描耗时 ${state.harvested.scanMs}ms · 共 ${items.length} 条</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:7px">
        ${items.length ? items.map((it, idx) => `
          <div class="harvest-card">
            <div class="card-row">
              <div style="display:flex;align-items:center;gap:6px">
                <span class="mbadge m-${esc(it.parsedHttp ? it.parsedHttp.method : 'CLI')}">${esc(it.parsedHttp ? it.parsedHttp.method : 'CLI')}</span>
                <span style="font-weight:600;font-size:12px">${esc(it.summary || (it.parsedHttp ? it.parsedHttp.url : '历史命令'))}</span>
                ${it.succeeded === true ? '<span style="color:#34d399;font-size:11px">✓ 跑通</span>' : it.succeeded === false ? '<span style="color:#fb7185;font-size:11px">✗ 失败</span>' : ''}
              </div>
              <button class="btn btn-sm btn-primary" data-action="import-harvest" data-idx="${idx}">+ 存为实验卡</button>
            </div>
            <div class="harvest-cmd">${esc(it.command)}</div>
          </div>
        `).join('') : '<div class="empty">未匹配到历史命令</div>'}
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = `
    <div class="topbar">
      <div class="seg">
        <button class="${state.tab === 'workbench' ? 'active' : ''}" data-action="tab" data-val="workbench">🧪 实验台 (${(state.lab.cards || []).length})</button>
        <button class="${state.tab === 'harvest' ? 'active' : ''}" data-action="tab" data-val="harvest">⚡ 历史提取 (${(state.harvested.items || []).length})</button>
      </div>
      <button class="btn btn-sm" data-action="refresh">↻ 刷新</button>
    </div>
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
    ${state.tab === 'workbench' ? renderWorkbench() : renderHarvest()}
  `;
}

// Single delegated click & input listeners on #root for zero GC churn!
document.getElementById('root').addEventListener('click', async (e) => {
  const target = e.target.closest('[data-action]');
  if (!target) return;
  const act = target.getAttribute('data-action');

  if (act === 'tab') { state.tab = target.getAttribute('data-val'); render(); }
  else if (act === 'refresh') { await fetchAll(); showToast('已刷新实验台与历史命令'); }
  else if (act === 'select') { state.selectedId = target.getAttribute('data-id'); state.editing = false; state.diffData = null; render(); }
  else if (act === 'edit') { state.editing = true; render(); }
  else if (act === 'cancel-edit') { state.editing = false; render(); }
  else if (act === 'new-card') {
    const res = await app.callServerTool({
      name: 'app_save_card',
      arguments: { card: { kind: 'http', name: 'New API Request', method: 'GET', url: 'https://httpbin.org/get' } },
    });
    if (res?.structuredContent?.ok) {
      state.lab = res.structuredContent.lab;
      state.selectedId = res.structuredContent.card.id;
      state.editing = true;
      render();
    }
  } else if (act === 'save-edit') {
    const active = getSelectedCard();
    if (!active) return;
    const card = {
      id: active.id,
      name: document.getElementById('fName')?.value?.trim() || active.name,
      kind: document.getElementById('fKind')?.value || 'http',
      method: document.getElementById('fMethod')?.value || 'GET',
      url: document.getElementById('fUrl')?.value || '',
      headers: document.getElementById('fHeaders')?.value || '',
      body: document.getElementById('fBody')?.value || '',
      command: document.getElementById('fCmd')?.value || '',
      cwd: document.getElementById('fCwd')?.value || '',
    };
    const res = await app.callServerTool({ name: 'app_save_card', arguments: { card } });
    if (res?.structuredContent?.ok) {
      state.lab = res.structuredContent.lab;
      state.editing = false;
      showToast('已保存卡片');
    }
  } else if (act === 'delete') {
    const id = target.getAttribute('data-id');
    const res = await app.callServerTool({ name: 'app_delete_card', arguments: { id } });
    if (res?.structuredContent?.ok) {
      state.lab = res.structuredContent.lab;
      if (state.selectedId === id) state.selectedId = state.lab.cards[0]?.id || null;
      state.diffData = null;
      render();
    }
  } else if (act === 'run') { await runCurrentCard(); }
  else if (act === 'diff-runs') { await toggleDiffLatest(); }
  else if (act === 'attach-run') { await sendRunToAgent(false); }
  else if (act === 'fix-run') { await sendRunToAgent(true); }
  else if (act === 'hfilter') { state.harvestFilter = target.getAttribute('data-val'); render(); }
  else if (act === 'import-harvest') {
    const q = state.harvestQuery.trim().toLowerCase();
    const filtered = (state.harvested.items || []).filter((it) => {
      if (state.harvestFilter !== 'all' && it.kind !== state.harvestFilter) return false;
      if (q && !it.command.toLowerCase().includes(q) && !(it.summary || '').toLowerCase().includes(q)) return false;
      return true;
    });
    const item = filtered[Number(target.getAttribute('data-idx'))];
    if (!item) return;
    const card = item.parsedHttp
      ? { kind: 'http', name: item.summary || item.parsedHttp.url.slice(0, 42), ...item.parsedHttp }
      : { kind: 'cli', name: item.summary || item.command.slice(0, 42), command: item.command };
    const res = await app.callServerTool({ name: 'app_save_card', arguments: { card } });
    if (res?.structuredContent?.ok) {
      state.lab = res.structuredContent.lab;
      state.selectedId = res.structuredContent.card.id;
      state.tab = 'workbench';
      showToast(`已导入「${card.name}」到实验台`);
    }
  }
});

document.getElementById('root').addEventListener('input', (e) => {
  if (e.target.hasAttribute('data-var-key')) {
    const active = getSelectedCard();
    if (!active) return;
    getCardVars(active)[e.target.getAttribute('data-var-key')] = e.target.value;
    updateLivePreviewOnly(active);
  } else if (e.target.id === 'harvestSearch') {
    state.harvestQuery = e.target.value;
    render();
    const inp = document.getElementById('harvestSearch');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }
});

app.ontoolresult = (res) => {
  if (res?.structuredContent?.ok) {
    state.lab = res.structuredContent.lab;
    state.harvested = res.structuredContent.harvested || state.harvested;
    if (!state.selectedId && state.lab.cards[0]) state.selectedId = state.lab.cards[0].id;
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
  if (!state.lab.cards.length) await fetchAll();
}

init();
