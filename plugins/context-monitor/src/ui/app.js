import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Context Monitor', version: '1.2.0' }, {});

const state = {
  data: null,
  selectedSessionId: null,
  activeTab: 'categories', // 'categories' | 'tools' | 'items' | 'timeline'
  barMode: 'context', // 'context' | 'window'
  toolSortMode: 'calls', // 'calls' | 'tokens'
  acctPeriod: 'today', // 'h5' | 'today' | 'week' | 'month' | 'all'
  showAcctModels: false,
  editingLimit: false,
  editingBudget: false,
  autoRefresh: false,
  loading: false,
  expandedSteps: new Set(),
  error: null,
  timerId: null,
};

const CAT_COLORS = {
  system_baseline: '#6366f1',
  tool_result: '#0ea5e9',
  tool_call: '#14b8a6',
  assistant_reply: '#10b981',
  thinking: '#8b5cf6',
  user_input: '#f59e0b',
  compaction_summary: '#ec4899',
  system_message: '#64748b',
};

function fmtTok(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}K`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(2)}K`;
  return String(num);
}

function fmtExact(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function usageBadgeClass(pct) {
  if (pct >= 80) return 'badge-danger';
  if (pct >= 60) return 'badge-warn';
  return 'badge-ok';
}

function barColor(pct) {
  if (pct >= 85) return '#ef4444';
  if (pct >= 60) return '#f59e0b';
  return '#10b981';
}

function formatTimeAgo(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec}s 前`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m 前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h 前`;
  return `${Math.round(diffHr / 24)}d 前`;
}

async function fetchBreakdown(conversationId = state.selectedSessionId) {
  if (state.loading) return;
  state.loading = true;
  render();
  try {
    const args = conversationId ? { conversation_id: conversationId } : {};
    const res = await app.callServerTool({
      name: 'app_get_session_breakdown',
      arguments: args,
    });
    if (res && res.structuredContent) {
      state.data = res.structuredContent;
      if (state.data.conversationId) state.selectedSessionId = state.data.conversationId;
      state.error = state.data.ok ? null : state.data.error || '读取失败';
    }
  } catch (err) {
    state.error = err?.message || String(err);
  } finally {
    state.loading = false;
    render();
  }
}

async function saveModelLimit(model, maxTokens) {
  await app.callServerTool({ name: 'app_save_model_limit', arguments: { model, max_tokens: Number(maxTokens) } });
  state.editingLimit = false;
  await fetchBreakdown(state.selectedSessionId);
}

async function saveAccountBudget(period, budgetTokens) {
  await app.callServerTool({ name: 'app_save_account_budget', arguments: { period, budget_tokens: Number(budgetTokens) } });
  state.editingBudget = false;
  await fetchBreakdown(state.selectedSessionId);
}

function toggleAutoRefresh() {
  state.autoRefresh = !state.autoRefresh;
  clearInterval(state.timerId);
  state.timerId = null;
  if (state.autoRefresh) {
    state.timerId = setInterval(() => {
      if (!document.hidden && !state.loading) fetchBreakdown(state.selectedSessionId);
    }, 4000);
  }
  render();
}

function renderAccountUsage(data) {
  const acct = data.accountUsage;
  if (!acct?.periods) return '';
  const p = acct.periods[state.acctPeriod] || acct.periods.today;
  const periodLabels = [
    ['h5', '近5h'],
    ['today', '今日'],
    ['week', '本周'],
    ['month', '本月'],
    ['all', '累计'],
  ];
  const hasBudget = state.acctPeriod !== 'all' && p.budgetTokens > 0;
  const pct = Math.min(100, p.budgetPct || 0);

  const budgetEditorHtml = state.editingBudget && state.acctPeriod !== 'all'
    ? `
      <div class="inline-editor">
        <span>设置「${periodLabels.find((x) => x[0] === state.acctPeriod)?.[1]}」Token 配额预警线：</span>
        <input type="number" id="budgetInput" value="${p.budgetTokens}" min="10000" step="1000000" />
        <button class="preset-btn" data-act="bpreset" data-val="50000000">50M</button>
        <button class="preset-btn" data-act="bpreset" data-val="150000000">150M</button>
        <button class="preset-btn" data-act="bpreset" data-val="500000000">500M</button>
        <button class="preset-btn" data-act="bpreset" data-val="1000000000">1B</button>
        <button class="btn btn-sm" data-act="save-budget">保存</button>
        <button class="btn btn-sm" data-act="cancel-budget">取消</button>
      </div>
    `
    : '';

  const modelsHtml = state.showAcctModels && (p.byModel || []).length
    ? `
      <div class="acct-models">
        ${p.byModel.map((m) => `
          <div class="acct-m-row">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.model)}</span>
            <span style="white-space:nowrap;color:var(--text-muted)">${fmtTok(m.totalTokens)} (${m.sharePct}%) · ¥${m.estCostCny}</span>
          </div>
        `).join('')}
      </div>
    `
    : '';

  return `
    <div class="card acct-card">
      <div class="card-head">
        <div class="card-title" title="基于本机全部 ${acct.totalSessionsScanned} 个 Antigravity 会话日志实时汇总（Antigravity 暂未开放官方服务端订阅配额 API，可点击配额自定义预警上限）">
          <span>👤 当前账号 Token Usage</span>
          <span style="font-size:10.5px;color:var(--text-dim);font-weight:500">(${acct.totalSessionsScanned} 会话)</span>
        </div>
        <div class="seg">
          ${periodLabels.map(([k, l]) => `<button class="${state.acctPeriod === k ? 'active' : ''}" data-act="acct-period" data-val="${k}">${l}</button>`).join('')}
        </div>
      </div>

      <div class="acct-bar-row">
        <div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap">
          <span class="acct-big" title="${fmtExact(p.totalTokens)} tokens">${esc(fmtTok(p.totalTokens))}</span>
          ${hasBudget ? `<span class="hero-slash">/</span><button class="limit-btn" data-act="edit-budget" title="点击修改该周期配额预警上限">${esc(fmtTok(p.budgetTokens))} ✎</button>` : '<span class="hero-slash">总累计</span>'}
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          ${hasBudget ? `<span class="badge ${usageBadgeClass(p.budgetPct)}">${p.budgetPct}%</span>` : ''}
          <button class="btn btn-sm" data-act="toggle-acct-models">${state.showAcctModels ? '收起模型 ▴' : '按模型 ▾'}</button>
        </div>
      </div>

      ${hasBudget ? `<div class="acct-track"><div class="acct-fill" style="width:${pct}%;background:${barColor(p.budgetPct)}"></div></div>` : ''}
      ${budgetEditorHtml}

      <div class="acct-grid">
        <div class="acct-kpi">
          <div class="acct-kpi-k">入 / 缓 / 出</div>
          <div class="acct-kpi-v">${fmtTok(p.inputTokens)} / ${fmtTok(p.cacheReadTokens)}</div>
          <div class="acct-kpi-s">输出 ${fmtTok(p.outputTokens)}</div>
        </div>
        <div class="acct-kpi">
          <div class="acct-kpi-k">活跃会话 / 轮次</div>
          <div class="acct-kpi-v">${p.sessions} / ${p.turns}</div>
          <div class="acct-kpi-s">工具调用 ${p.toolCalls} 次</div>
        </div>
        <div class="acct-kpi">
          <div class="acct-kpi-k">账号缓存命中</div>
          <div class="acct-kpi-v">${p.cacheHitRate}%</div>
          <div class="acct-kpi-s">缓存已省 ¥${p.cacheSavedCny}</div>
        </div>
        <div class="acct-kpi">
          <div class="acct-kpi-k">预估费用</div>
          <div class="acct-kpi-v">¥${p.estCostCny}</div>
          <div class="acct-kpi-s">$${p.estCostUsd}</div>
        </div>
      </div>
      ${modelsHtml}
    </div>
  `;
}

function renderTimelineSvg(timeline, maxContextTokens) {
  if (!timeline || timeline.length === 0) return '<div class="empty">暂无轮次记录</div>';
  const width = 560;
  const height = 175;
  const padL = 46;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxData = Math.max(...timeline.map((t) => t.totalContextTokens), 1000);
  const yMax = Math.max(maxData * 1.15, 1000);
  const xAt = (i) => (timeline.length === 1 ? padL + plotW / 2 : padL + (i / (timeline.length - 1)) * plotW);
  const yAt = (v) => padT + plotH - (Math.min(v, yMax) / yMax) * plotH;

  const totalPts = timeline.map((t, i) => `${xAt(i).toFixed(1)},${yAt(t.totalContextTokens).toFixed(1)}`).join(' ');
  const cachePts = timeline.map((t, i) => `${xAt(i).toFixed(1)},${yAt(t.cacheReadTokens).toFixed(1)}`).join(' ');
  const areaPath =
    timeline.length > 1
      ? `M ${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${timeline.map((t, i) => `${xAt(i).toFixed(1)},${yAt(t.totalContextTokens).toFixed(1)}`).join(' L ')} L ${xAt(timeline.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : '';

  const yTicks = [0, 0.5, 1].map((ratio) => {
    const val = Math.round(yMax * ratio);
    const y = yAt(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="var(--border-soft)" stroke-dasharray="3 3" />
      <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-dim)" font-size="10" font-family="var(--mono)">${esc(fmtTok(val))}</text>
    `;
  });

  const compactionLines = timeline
    .map((t, i) => {
      if (!t.isCompaction) return '';
      const x = xAt(i).toFixed(1);
      return `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="#ec4899" stroke-width="1.5" stroke-dasharray="4 3" /><text x="${Number(x) + 3}" y="${padT + 10}" fill="#ec4899" font-size="9.5" font-weight="600">/compact</text>`;
    })
    .join('');

  const dots = timeline
    .map((t, i) => {
      const cx = xAt(i).toFixed(1);
      const cy = yAt(t.totalContextTokens).toFixed(1);
      const fill = t.isCompaction ? '#ec4899' : '#38bdf8';
      return `<circle cx="${cx}" cy="${cy}" r="3" fill="${fill}"><title>Turn #${t.turn} (step ${t.stepIndex}): Context ${fmtExact(t.totalContextTokens)} | Cache ${fmtExact(t.cacheReadTokens)} | Out ${fmtExact(t.outputTokens)} | Tools: ${t.toolCallCount}</title></circle>`;
    })
    .join('');

  return `
    <div class="chart-box">
      <div class="chart-legend">
        <span class="legend-item"><span class="legend-line" style="background:#38bdf8"></span>总上下文 (Input + Cache)</span>
        <span class="legend-item"><span class="legend-line" style="background:#10b981"></span>缓存命中</span>
        <span class="legend-item"><span class="legend-line" style="background:#ec4899"></span>/compact 压缩点</span>
      </div>
      <svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;overflow:visible">
        ${yTicks.join('')}
        ${areaPath ? `<path d="${areaPath}" fill="#38bdf8" fill-opacity="0.12" />` : ''}
        <polyline fill="none" stroke="#10b981" stroke-width="1.8" points="${cachePts}" />
        <polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${totalPts}" />
        ${compactionLines}
        ${dots}
        <text x="${padL}" y="${height - 5}" fill="var(--text-dim)" font-size="10">Turn 1</text>
        <text x="${width - padR}" y="${height - 5}" text-anchor="end" fill="var(--text-dim)" font-size="10">Turn ${timeline.length} (Max: ${esc(fmtTok(maxContextTokens))})</text>
      </svg>
    </div>
  `;
}

function renderTabBody(data) {
  if (state.activeTab === 'categories') {
    const hints = data.configHints || {};
    const hintParts = [];
    if (hints.userSkillCount) hintParts.push(`用户 Skills: ${hints.userSkillCount}`);
    if (hints.pluginCount) hintParts.push(`插件: ${hints.pluginCount}`);
    if (hints.mcpServerCount) hintParts.push(`全局 MCP: ${hints.mcpServerCount}`);
    if (hints.ruleFiles?.length) hintParts.push(`全局 Rules: ${hints.ruleFiles.map((r) => r.name).join(', ')}`);

    const rows = (data.categories || [])
      .map((c) => {
        const baselineExtra =
          c.key === 'system_baseline' && hintParts.length
            ? `<div class="hint-note">固定底座含内置 System Prompt + 工具 Schema + ${esc(hintParts.join(' · '))}</div>`
            : '';
        return `
          <div class="cat-row">
            <div class="cat-head">
              <div class="cat-name">
                <span class="swatch" style="background:${esc(c.color)}"></span>
                <span class="cat-title" title="${esc(c.label)}">${esc(c.label)}</span>
              </div>
              <div class="cat-metrics">${esc(fmtTok(c.tokens))}<span>${c.shareOfContextPct}% · ${c.count}项</span></div>
            </div>
            <div class="mini-track"><div class="mini-fill" style="width:${Math.max(1, Math.min(100, c.shareOfContextPct))}%;background:${esc(c.color)}"></div></div>
            ${baselineExtra}
          </div>
        `;
      })
      .join('');
    return `<div class="list">${rows || '<div class="empty">暂无分类数据</div>'}</div>`;
  }

  if (state.activeTab === 'tools') {
    const rawTools = data.byTool || [];
    const ts = data.summary.turnStats || {};
    if (!rawTools.length) return '<div class="empty">本会话暂无工具调用记录</div>';

    const byCalls = state.toolSortMode === 'calls';
    const tools = [...rawTools].sort((a, b) => (byCalls ? b.calls - a.calls || b.tokens - a.tokens : b.tokens - a.tokens || b.calls - a.calls));
    const maxVal = Math.max(...tools.map((t) => (byCalls ? t.calls : t.tokens)), 1);

    const distSegs = tools
      .filter((t) => (byCalls ? t.callSharePct : t.tokenShareOfToolsPct) > 0)
      .map((t) => {
        const pct = byCalls ? t.callSharePct : t.tokenShareOfToolsPct;
        return `<div class="stacked-seg" style="width:${pct}%;background:${esc(t.color)}" title="${esc(t.name)}: ${t.calls} 次 (${t.callSharePct}%) · ${fmtTok(t.tokens)} tok (${t.shareOfContextPct}%)"></div>`;
      })
      .join('');

    const rows = tools
      .map((t) => {
        const val = byCalls ? t.calls : t.tokens;
        const w = Math.max(2, Math.round((val / maxVal) * 100));
        return `
          <div class="cat-row">
            <div class="cat-head">
              <div class="cat-name">
                <span class="swatch" style="background:${esc(t.color)}"></span>
                <span class="cat-title" style="font-family:var(--mono)">${esc(t.name)}</span>
                ${t.errors > 0 ? `<span class="err-pill">报错×${t.errors}</span>` : ''}
              </div>
              <div class="cat-metrics">
                ${byCalls ? `${t.calls} 次<span>${t.callSharePct}% · ${fmtTok(t.tokens)} tok</span>` : `${fmtTok(t.tokens)}<span>${t.shareOfContextPct}% · ${t.calls} 次</span>`}
              </div>
            </div>
            <div class="mini-track"><div class="mini-fill" style="width:${w}%;background:${esc(t.color)}"></div></div>
            <div class="hint-note" style="font-family:var(--mono)">触发轮次 ${t.turnsUsed} · 窗口均耗 ${fmtTok(t.avgTokensPerCall)}/次 · 输出 ${fmtTok(t.resultTokens)} / 入参 ${fmtTok(t.callTokens)}</div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="tool-summary-bar">
        <span>Tool Call 轮次 <b>${ts.toolCallTurns}</b> · 总调用 <b>${ts.totalToolCalls}</b> 次 · 均并行 <b>${ts.avgToolsPerCallTurn}</b> (峰值 ${ts.maxParallelTools})</span>
        <div class="seg">
          <button class="${byCalls ? 'active' : ''}" data-act="tool-sort" data-val="calls">按调用次数</button>
          <button class="${!byCalls ? 'active' : ''}" data-act="tool-sort" data-val="tokens">按 Token 占用</button>
        </div>
      </div>
      <div class="stacked-track" style="height:10px">${distSegs}</div>
      <div class="list">${rows}</div>
    `;
  }

  if (state.activeTab === 'items') {
    const items = data.topItems || [];
    if (!items.length) return '<div class="empty">当前上下文窗口中暂无步骤记录</div>';
    return `<div class="list">${items
      .map((it, idx) => {
        const key = `${it.stepIndex}-${idx}`;
        const isOpen = state.expandedSteps.has(key);
        const color = CAT_COLORS[it.category] || '#64748b';
        return `
          <div class="item-row ${isOpen ? 'open' : ''}" data-act="toggle-item" data-key="${esc(key)}">
            <div class="item-top">
              <div class="item-left">
                <span class="swatch" style="background:${color}"></span>
                <span class="step-pill">#${it.stepIndex}</span>
                <span class="item-label" title="${esc(it.label)}">${esc(it.label)}</span>
              </div>
              <div class="cat-metrics">${esc(fmtTok(it.tokens))}<span>${it.shareOfContextPct}%</span></div>
            </div>
            <div class="item-preview">${esc(it.preview || '(无文本预览)')}\n\n[字符数: ${fmtExact(it.chars)} · 校准约 ${fmtExact(it.tokens)} tokens]</div>
          </div>
        `;
      })
      .join('')}</div>`;
  }

  return renderTimelineSvg(data.timeline, data.summary.maxContextTokens);
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  const data = state.data;
  if (!data) {
    root.innerHTML = `<div class="empty">${state.error ? esc(state.error) : '正在加载会话与账号上下文数据…'}</div>`;
    return;
  }

  const sessions = data.sessions || [];
  const optionsHtml = sessions
    .map((s) => {
      const selected = s.id === data.conversationId ? 'selected' : '';
      const activeMark = s.isActive ? '● ' : '';
      const shortTitle = s.title.length > 34 ? s.title.slice(0, 34) + '…' : s.title;
      return `<option value="${esc(s.id)}" ${selected}>${activeMark}${esc(shortTitle)} (${fmtTok(s.currentContextTokens)} · ${s.usagePct}%)</option>`;
    })
    .join('');

  if (!data.ok) {
    root.innerHTML = `
      <div class="topbar">
        <select class="session-select" id="sessionSelect">${optionsHtml}</select>
        <button class="btn" data-act="refresh">↻ 刷新</button>
      </div>
      ${renderAccountUsage(data)}
      <div class="card"><div class="empty">${esc(data.error || '无法读取会话日志')}</div></div>
    `;
    return;
  }

  const s = data.summary;
  const ts = s.turnStats || {};
  const cats = data.categories || [];
  const toolTurnRatio = ts.modelTurns > 0 ? Math.round((ts.toolCallTurns / ts.modelTurns) * 100) : 0;

  const totalDenominator =
    state.barMode === 'window'
      ? Math.max(s.maxContextTokens, s.currentContextTokens, 1)
      : Math.max(s.currentContextTokens, 1);

  const stackedSegs = cats
    .filter((c) => c.tokens > 0)
    .map((c) => {
      const pct = (c.tokens / totalDenominator) * 100;
      return `<div class="stacked-seg" style="width:${pct.toFixed(2)}%;background:${esc(c.color)}" title="${esc(c.shortLabel)}: ${fmtExact(c.tokens)} tokens (${c.shareOfContextPct}%)"></div>`;
    })
    .join('');

  const limitEditorHtml = state.editingLimit
    ? `
      <div class="inline-editor">
        <span>设置 <code>${esc(data.model)}</code> 窗口上限：</span>
        <input type="number" id="limitInput" value="${s.maxContextTokens}" min="4096" step="1000" />
        <button class="preset-btn" data-act="lpreset" data-val="128000">128K</button>
        <button class="preset-btn" data-act="lpreset" data-val="200000">200K</button>
        <button class="preset-btn" data-act="lpreset" data-val="1000000">1M</button>
        <button class="preset-btn" data-act="lpreset" data-val="2000000">2M</button>
        <button class="btn btn-sm" data-act="save-limit">保存</button>
        <button class="btn btn-sm" data-act="cancel-limit">取消</button>
      </div>
    `
    : '';

  root.innerHTML = `
    <div class="topbar">
      <select class="session-select" id="sessionSelect" title="切换会话">
        ${optionsHtml || `<option value="${esc(data.conversationId)}">${esc(data.title)}</option>`}
      </select>
      <button class="btn" data-act="refresh" ${state.loading ? 'disabled' : ''}>${state.loading ? '…' : '↻ 刷新'}</button>
      <button class="btn ${state.autoRefresh ? 'active' : ''}" data-act="auto" title="每 4 秒自动刷新（切后台自动暂停）">
        <span class="dot-live"></span>实时
      </button>
      ${typeof data.computeMs === 'number' ? `<span class="perf-pill" title="服务端本次分析计算耗时">${data.computeMs}ms</span>` : ''}
    </div>

    ${renderAccountUsage(data)}

    <div class="card">
      <div class="hero-top">
        <div class="hero-nums">
          <span class="hero-primary" title="${fmtExact(s.currentContextTokens)} tokens">${esc(fmtTok(s.currentContextTokens))}</span>
          <span class="hero-slash">/</span>
          <button class="limit-btn" data-act="edit-limit" title="点击修改该模型的上下文窗口上限">${esc(fmtTok(s.maxContextTokens))} ✎</button>
        </div>
        <span class="badge ${usageBadgeClass(s.usagePct)}">${s.usagePct}% 上下文</span>
      </div>

      <div class="meta-row">
        <div>
          <span class="model-tag">${esc(data.model)}</span>
          <span style="margin-left:6px">剩余 ${esc(fmtTok(s.remainingTokens))}</span>
        </div>
        <div>
          ${s.compactionCount > 0 ? `<span class="badge badge-neutral" style="margin-right:6px">已压缩 ${s.compactionCount} 次</span>` : ''}
          <span>更新于 ${esc(formatTimeAgo(data.updatedAt))}</span>
        </div>
      </div>

      ${limitEditorHtml}

      <div class="bar-header">
        <span>当前窗口构成分布</span>
        <div class="seg">
          <button class="${state.barMode === 'context' ? 'active' : ''}" data-act="barmode" data-val="context">占当前</button>
          <button class="${state.barMode === 'window' ? 'active' : ''}" data-act="barmode" data-val="window">占总窗口</button>
        </div>
      </div>
      <div class="stacked-track">${stackedSegs}</div>

      <div class="live-total-box">
        <div class="live-total-main">
          <span style="font-size:11.5px;color:var(--text-muted);font-weight:600">本次对话实时总量</span>
          <span class="live-total-val" title="${fmtExact(s.sessionTotalTokens)} tokens">${esc(fmtTok(s.sessionTotalTokens))}</span>
          <span class="badge badge-neutral">≈ ¥${s.sessionEstCostCny}</span>
        </div>
        <div class="live-total-parts">
          <span>入 ${fmtTok(s.cumulativeUncachedInputTokens)}</span>
          <span>缓 ${fmtTok(s.cumulativeCacheReadTokens)} (${s.sessionCacheHitRate}%)</span>
          <span>出 ${fmtTok(s.cumulativeOutputTokens)}</span>
          <span style="color:#34d399">省 ¥${s.sessionCacheSavedCny}</span>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-label">人对话轮次</div>
          <div class="kpi-val">${ts.userTurns} <span style="font-size:11px;font-weight:500;color:var(--text-muted)">轮</span></div>
          <div class="kpi-sub">均 ${ts.avgModelTurnsPerUser} 次模型响应/问</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">模型回复轮次</div>
          <div class="kpi-val">${ts.modelTurns} <span style="font-size:11px;font-weight:500;color:var(--text-muted)">轮</span></div>
          <div class="kpi-sub">文本 ${ts.textReplyTurns} · 纯工具 ${ts.toolOnlyTurns}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Tool Call 轮次</div>
          <div class="kpi-val">${ts.toolCallTurns} <span style="font-size:11px;font-weight:500;color:var(--text-muted)">轮</span></div>
          <div class="kpi-sub">占模型调用 ${toolTurnRatio}%</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Tool 调用总次</div>
          <div class="kpi-val">${ts.totalToolCalls} <span style="font-size:11px;font-weight:500;color:var(--text-muted)">次</span></div>
          <div class="kpi-sub">均 ${ts.avgToolsPerCallTurn}/轮 · 峰值 ${ts.maxParallelTools}${ts.toolErrorCount ? ` · 错${ts.toolErrorCount}` : ''}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">本轮缓存命中</div>
          <div class="kpi-val">${s.cacheHitRate}%</div>
          <div class="kpi-sub">Cache ${fmtTok(s.cacheReadTokens)}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">当前窗口轮次</div>
          <div class="kpi-val">${s.activeWindowTurns}</div>
          <div class="kpi-sub">${s.pendingDeltaTokens > 0 ? `待发 +${fmtTok(s.pendingDeltaTokens)}` : `总步骤 ${s.totalSteps}`}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="tabs">
        <button class="tab ${state.activeTab === 'categories' ? 'active' : ''}" data-act="tab" data-val="categories">分类拆解</button>
        <button class="tab ${state.activeTab === 'tools' ? 'active' : ''}" data-act="tab" data-val="tools">工具分布 (${(data.byTool || []).length})</button>
        <button class="tab ${state.activeTab === 'items' ? 'active' : ''}" data-act="tab" data-val="items">最大步骤 (${(data.topItems || []).length})</button>
        <button class="tab ${state.activeTab === 'timeline' ? 'active' : ''}" data-act="tab" data-val="timeline">增长曲线</button>
      </div>
      ${renderTabBody(data)}
    </div>

    <div class="footer-note">
      会话窗口与账号 Token 用量均来自本机官方日志真实计数（多级增量缓存，零卡顿）· Antigravity 暂未向插件开放服务端订阅配额 API，账号进度条支持自定义预警上限
    </div>
  `;
}

// Single delegated click & change listeners (zero listener churn!)
document.getElementById('root').addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.getAttribute('data-act');

  if (act === 'refresh') fetchBreakdown(state.selectedSessionId);
  else if (act === 'auto') toggleAutoRefresh();
  else if (act === 'acct-period') { state.acctPeriod = el.getAttribute('data-val'); state.editingBudget = false; render(); }
  else if (act === 'toggle-acct-models') { state.showAcctModels = !state.showAcctModels; render(); }
  else if (act === 'edit-budget') { state.editingBudget = !state.editingBudget; render(); }
  else if (act === 'cancel-budget') { state.editingBudget = false; render(); }
  else if (act === 'bpreset') { const inp = document.getElementById('budgetInput'); if (inp) inp.value = el.getAttribute('data-val'); }
  else if (act === 'save-budget') { const inp = document.getElementById('budgetInput'); if (inp?.value) saveAccountBudget(state.acctPeriod, inp.value); }
  else if (act === 'edit-limit') { state.editingLimit = !state.editingLimit; render(); }
  else if (act === 'cancel-limit') { state.editingLimit = false; render(); }
  else if (act === 'lpreset') { const inp = document.getElementById('limitInput'); if (inp) inp.value = el.getAttribute('data-val'); }
  else if (act === 'save-limit') { const inp = document.getElementById('limitInput'); if (inp?.value && state.data) saveModelLimit(state.data.model, inp.value); }
  else if (act === 'barmode') { state.barMode = el.getAttribute('data-val'); render(); }
  else if (act === 'tab') { state.activeTab = el.getAttribute('data-val'); render(); }
  else if (act === 'tool-sort') { state.toolSortMode = el.getAttribute('data-val'); render(); }
  else if (act === 'toggle-item') {
    const key = el.getAttribute('data-key');
    if (state.expandedSteps.has(key)) state.expandedSteps.delete(key);
    else state.expandedSteps.add(key);
    el.classList.toggle('open');
  }
});

document.getElementById('root').addEventListener('change', (e) => {
  if (e.target.id === 'sessionSelect') {
    state.selectedSessionId = e.target.value;
    state.expandedSteps.clear();
    fetchBreakdown(state.selectedSessionId);
  }
});

let hostDelivered = false;
let fallbackTimer = null;

app.ontoolinput = () => {
  hostDelivered = true;
  clearTimeout(fallbackTimer);
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  hostDelivered = true;
  clearTimeout(fallbackTimer);
  state.loading = false;
  if (result?.structuredContent) {
    state.data = result.structuredContent;
    if (state.data.conversationId) state.selectedSessionId = state.data.conversationId;
    state.error = state.data.ok ? null : state.data.error || null;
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
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.setAttribute('data-theme', ctx.theme);
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (!state.data && !hostDelivered) {
      fallbackTimer = setTimeout(() => {
        if (!state.data && !hostDelivered) fetchBreakdown(null);
      }, 350);
    }
  } catch (err) {
    state.error = `初始化失败: ${err?.message || err}`;
    render();
  }
}

init();
