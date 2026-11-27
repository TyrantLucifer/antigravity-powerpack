import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Model Arena', version: '1.0.0' }, {});

const state = {
  data: null,
  caps: {},
  tab: 'arena', // 'arena' | 'leaderboard'
  selectedModels: new Set(['flash', 'pro']),
  promptText: '',
  blindMode: true,
  activeMatchId: null,
  launching: false,
  pollTimer: null,
  toast: '',
  toastTimer: null,
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg) {
  state.toast = msg;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { state.toast = ''; render(); }, 3500);
  render();
}

function scheduleSmartPoll() {
  clearTimeout(state.pollTimer);
  state.pollTimer = null;
  if (document.hidden) return;
  if (state.data?.activeMatch?.anyRunning) {
    state.pollTimer = setTimeout(() => fetchArena(state.activeMatchId), 2500);
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.data?.activeMatch?.anyRunning) {
    fetchArena(state.activeMatchId);
  } else {
    clearTimeout(state.pollTimer);
  }
});

async function fetchArena(matchId = state.activeMatchId) {
  const args = matchId ? { match_id: matchId } : {};
  const res = await app.callServerTool({ name: 'app_get_arena', arguments: args });
  if (res?.structuredContent?.ok) {
    state.data = res.structuredContent;
    if (state.data.activeMatch) state.activeMatchId = state.data.activeMatch.id;
    render();
    scheduleSmartPoll();
  }
}

async function launchMatch() {
  if (state.launching) return;
  const models = [...state.selectedModels];
  if (!state.promptText.trim()) return showToast('请先输入 PK 题目 Prompt');
  if (models.length < 2) return showToast('请至少勾选 2 个模型进行并发 PK');

  state.launching = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_start_match',
      arguments: { prompt: state.promptText.trim(), models, blind: state.blindMode },
    });
    if (res?.isError) {
      showToast(res.structuredContent?.error || '启动并发 PK 失败');
    } else if (res?.structuredContent?.ok) {
      state.data = res.structuredContent;
      state.activeMatchId = state.data.activeMatch?.id || null;
      showToast(`已并发派发 ${models.length} 个模型开始作答！`);
      scheduleSmartPoll();
    }
  } catch (err) {
    showToast(`启动失败: ${err?.message || err}`);
  } finally {
    state.launching = false;
    render();
  }
}

async function adoptReply(slot) {
  const match = state.data?.activeMatch;
  const c = match?.contenders?.find((x) => x.slot === slot);
  if (!c || !c.reply) return showToast('该模型尚未生成回复');
  const md = `### Model Arena 采纳方案（${c.actualModel}）\n\n**原问题**：${match.prompt}\n\n${c.reply}`;
  if (state.caps?.updateModelContext) {
    await app.updateModelContext({ content: [{ type: 'text', text: md }] });
    showToast(`已将 ${match.revealed ? c.actualModel : `Model ${c.slot}`} 的回答挂载到主对话上下文！`);
  } else {
    await navigator.clipboard.writeText(md).catch(() => {});
    showToast('已复制该模型回复到剪贴板');
  }
}

function renderArenaTab() {
  const data = state.data;
  const models = data?.availableModels || ['flash_lite', 'flash', 'pro'];
  const match = data?.activeMatch;

  const historySelect = (data?.history || []).length
    ? `<select id="matchSelect" style="background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:4px 8px;font-size:12px;max-width:260px">
        ${data.history.map((h) => `<option value="${esc(h.id)}" ${match?.id === h.id ? 'selected' : ''}>${esc(h.prompt)} (${h.models.length}模型)</option>`).join('')}
      </select>`
    : '';

  let matchHtml = '<div class="empty">在上方选择 2~4 个模型并输入问题，点击「⚔️ 开始并发 PK」即可同题竞技</div>';
  if (match) {
    matchHtml = `
      <div class="topbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <strong>当前对局</strong>
          ${historySelect}
          ${match.anyRunning ? '<span class="run-dot running">● 并发作答中（自动刷新）</span>' : '<span class="run-dot idle">✓ 全部完成</span>'}
        </div>
        <div style="display:flex;gap:6px">
          ${match.blind && !match.revealed ? '<span class="award">🙈 盲测中 · 投票后揭晓模型名</span>' : ''}
          <button class="btn btn-sm" data-act="refresh">↻ 刷新</button>
          <button class="btn btn-sm" data-act="del-match" data-id="${esc(match.id)}">🗑 删除</button>
        </div>
      </div>

      <div class="arena-grid">
        ${match.contenders.map((c) => {
          const isWin = match.winnerSlot === c.slot;
          const displayName = match.revealed ? c.actualModel : `Model ${c.slot}`;
          const running = c.runState === 'RUN_STATE_RUNNING';
          const err = c.runState === 'ERROR';
          return `
            <div class="contender ${isWin ? 'winner' : ''}">
              <div class="c-head">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span class="slot-badge">${esc(displayName)}</span>
                  ${isWin ? '<span class="award">🏆 胜出</span>' : ''}
                  ${match.fastestSlot === c.slot ? '<span class="award">⚡ 最快</span>' : ''}
                  ${match.cheapestSlot === c.slot ? '<span class="award">💰 最省</span>' : ''}
                </div>
                <span class="run-dot ${running ? 'running' : err ? 'err' : 'idle'}">${running ? '● 生成中…' : err ? '✗ 失败' : '✓ 完成'}</span>
              </div>
              <div class="metrics-strip">
                <div class="m-cell"><span>耗时 / 速度</span>${c.elapsedSec ? `${c.elapsedSec}s` : '—'} · ${c.speedTps ? `${c.speedTps}/s` : '—'}</div>
                <div class="m-cell"><span>总 Token</span>${c.totalTokens ? c.totalTokens.toLocaleString() : '—'}</div>
                <div class="m-cell"><span>估算费用</span>¥${c.estCostCny}</div>
              </div>
              <div class="reply-pane">${c.reply ? esc(c.reply) : c.launchError ? esc(c.launchError) : running ? '正在思考并生成回复…' : '（等待响应或无文本输出）'}</div>
              <div class="c-foot">
                <button class="btn btn-sm ${isWin ? 'btn-gold' : ''}" data-act="vote" data-slot="${esc(c.slot)}">${isWin ? '🏆 已投票' : '🏆 选为最佳'}</button>
                <button class="btn btn-sm btn-sky" data-act="adopt" data-slot="${esc(c.slot)}">${state.caps?.updateModelContext ? '📌 采纳到主对话' : '📋 复制回答'}</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="topbar">
        <strong>选择参赛模型（2~4 个）</strong>
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);cursor:pointer">
          <input type="checkbox" id="blindToggle" ${state.blindMode ? 'checked' : ''} /> 🙈 盲测模式（隐藏模型名直到投票）
        </label>
      </div>
      <div class="model-pills">
        ${models.map((m) => `<button class="mpill ${state.selectedModels.has(m) ? 'selected' : ''}" data-act="toggle-model" data-model="${esc(m)}">${esc(m)}</button>`).join('')}
      </div>
      <textarea class="prompt-box" id="arenaPrompt" placeholder="输入同一道架构设计 / 代码优化 / 疑难排查题，让多个模型并发 PK…">${esc(state.promptText)}</textarea>
      <div class="topbar">
        <span style="font-size:11.5px;color:var(--muted)">已选 ${state.selectedModels.size} 个模型${data && !data.serviceAvailable ? ' · 注：当前环境未暴露 LS 端口，需在 Antigravity 内运行' : ''}</span>
        <button class="btn btn-primary" data-act="launch" ${state.launching ? 'disabled' : ''}>${state.launching ? '并发派发中…' : '⚔️ 开始并发 PK'}</button>
      </div>
    </div>
    ${matchHtml}
  `;
}

function renderLeaderboard() {
  const lb = state.data?.leaderboard || [];
  return `
    <div class="card">
      <strong>🏆 个人模型胜率排行榜（基于历史盲测投票）</strong>
      ${lb.length ? lb.map((r, i) => `
        <div class="lb-row">
          <span style="font-family:var(--mono);font-weight:700;min-width:160px">#${i + 1} ${esc(r.model)}</span>
          <div class="lb-bar"><div class="lb-fill" style="width:${r.winRate}%"></div></div>
          <span style="font-family:var(--mono);font-size:12px"><b>${r.winRate}%</b> (${r.wins}胜 / ${r.games}场)</span>
        </div>
      `).join('') : '<div class="empty">还没有投票记录，完成一场 PK 并点击「🏆 选为最佳」即可积累个人排行榜！</div>'}
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = `
    <div class="topbar">
      <div class="seg">
        <button class="${state.tab === 'arena' ? 'active' : ''}" data-act="tab" data-val="arena">⚔️ 并发 PK 台</button>
        <button class="${state.tab === 'leaderboard' ? 'active' : ''}" data-act="tab" data-val="leaderboard">🏆 胜率榜 (${(state.data?.leaderboard || []).length})</button>
      </div>
      <span style="font-size:11px;color:var(--dim)">并行拉起后台会话 · 零空闲轮询</span>
    </div>
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}
    ${state.tab === 'arena' ? renderArenaTab() : renderLeaderboard()}
  `;
}

document.getElementById('root').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.getAttribute('data-act');

  if (act === 'tab') { state.tab = el.getAttribute('data-val'); render(); }
  else if (act === 'refresh') { await fetchArena(state.activeMatchId); }
  else if (act === 'toggle-model') {
    const m = el.getAttribute('data-model');
    if (state.selectedModels.has(m)) state.selectedModels.delete(m);
    else if (state.selectedModels.size < 4) state.selectedModels.add(m);
    else showToast('单场最多同时 PK 4 个模型');
    render();
  } else if (act === 'launch') { await launchMatch(); }
  else if (act === 'vote') {
    const res = await app.callServerTool({
      name: 'app_vote_winner',
      arguments: { match_id: state.data.activeMatch.id, winner_slot: el.getAttribute('data-slot') },
    });
    if (res?.structuredContent?.ok) {
      state.data = res.structuredContent;
      showToast('投票成功！已揭晓参赛模型并更新胜率榜');
    }
  } else if (act === 'adopt') { await adoptReply(el.getAttribute('data-slot')); }
  else if (act === 'del-match') {
    const res = await app.callServerTool({ name: 'app_delete_match', arguments: { match_id: el.getAttribute('data-id') } });
    if (res?.structuredContent?.ok) {
      state.data = res.structuredContent;
      state.activeMatchId = state.data.activeMatch?.id || null;
      render();
    }
  }
});

document.getElementById('root').addEventListener('input', (e) => {
  if (e.target.id === 'arenaPrompt') state.promptText = e.target.value;
});

document.getElementById('root').addEventListener('change', (e) => {
  if (e.target.id === 'blindToggle') { state.blindMode = e.target.checked; }
  else if (e.target.id === 'matchSelect') { fetchArena(e.target.value); }
});

app.ontoolresult = (res) => {
  if (res?.structuredContent?.ok) {
    state.data = res.structuredContent;
    if (state.data.activeMatch) state.activeMatchId = state.data.activeMatch.id;
    render();
    scheduleSmartPoll();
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
  if (!state.data) await fetchArena(null);
}

init();
