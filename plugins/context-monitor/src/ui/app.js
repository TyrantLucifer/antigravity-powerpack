import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Context Monitor', version: '1.0.0' }, {});

const state = {
  data: null,
  selectedSessionId: null,
  activeTab: 'categories', // 'categories' | 'tools' | 'items' | 'timeline'
  barMode: 'context', // 'context' | 'window'
  autoRefresh: false,
  loading: false,
  editingLimit: false,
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
      if (state.data.conversationId) {
        state.selectedSessionId = state.data.conversationId;
      }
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
  try {
    await app.callServerTool({
      name: 'app_save_model_limit',
      arguments: { model, max_tokens: Number(maxTokens) },
    });
    state.editingLimit = false;
    await fetchBreakdown(state.selectedSessionId);
  } catch (err) {
    state.error = err?.message || String(err);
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
      if (!state.loading) fetchBreakdown(state.selectedSessionId);
    }, 4000);
  }
  render();
}

function renderTimelineSvg(timeline, maxContextTokens) {
  if (!timeline || timeline.length === 0) {
    return '<div class="empty">暂无轮次记录</div>';
  }
  const width = 560;
  const height = 180;
  const padL = 46;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxData = Math.max(...timeline.map((t) => t.totalContextTokens), 1000);
  const yMax = Math.max(maxData * 1.15, 1000);

  const xAt = (i) =>
    timeline.length === 1 ? padL + plotW / 2 : padL + (i / (timeline.length - 1)) * plotW;
  const yAt = (v) => padT + plotH - (Math.min(v, yMax) / yMax) * plotH;

  const totalPts = timeline.map((t, i) => `${xAt(i).toFixed(1)},${yAt(t.totalContextTokens).toFixed(1)}`).join(' ');
  const cachePts = timeline.map((t, i) => `${xAt(i).toFixed(1)},${yAt(t.cacheReadTokens).toFixed(1)}`).join(' ');

  const areaPath =
    timeline.length > 1
      ? `M ${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${timeline
          .map((t, i) => `${xAt(i).toFixed(1)},${yAt(t.totalContextTokens).toFixed(1)}`)
          .join(' L ')} L ${xAt(timeline.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`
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
      return `
        <line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="#ec4899" stroke-width="1.5" stroke-dasharray="4 3" />
        <text x="${Number(x) + 3}" y="${padT + 10}" fill="#ec4899" font-size="9.5" font-weight="600">/compact</text>
      `;
    })
    .join('');

  const dots = timeline
    .map((t, i) => {
      const cx = xAt(i).toFixed(1);
      const cy = yAt(t.totalContextTokens).toFixed(1);
      const fill = t.isCompaction ? '#ec4899' : '#38bdf8';
      return `<circle cx="${cx}" cy="${cy}" r="3" fill="${fill}"><title>Turn #${t.turn} (step ${t.stepIndex}): Total ${fmtExact(t.totalContextTokens)} | Cache ${fmtExact(t.cacheReadTokens)} | Out ${fmtExact(t.outputTokens)}</title></circle>`;
    })
    .join('');

  return `
    <div class="chart-box">
      <div class="chart-legend">
        <span class="legend-item"><span class="legend-line" style="background:#38bdf8"></span>总上下文 (Input + Cache)</span>
        <span class="legend-item"><span class="legend-line" style="background:#10b981"></span>缓存命中 (Cache Read)</span>
        <span class="legend-item"><span class="legend-line" style="background:#ec4899"></span>上下文压缩 (Checkpoint)</span>
      </div>
      <svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;overflow:visible">
        ${yTicks.join('')}
        ${areaPath ? `<path d="${areaPath}" fill="#38bdf8" fill-opacity="0.12" />` : ''}
        <polyline fill="none" stroke="#10b981" stroke-width="1.8" points="${cachePts}" />
        <polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${totalPts}" />
        ${compactionLines}
        ${dots}
        <text x="${padL}" y="${height - 5}" fill="var(--text-dim)" font-size="10">Turn 1</text>
        <text x="${width - padR}" y="${height - 5}" text-anchor="end" fill="var(--text-dim)" font-size="10">Turn ${timeline.length} (Max Window: ${esc(fmtTok(maxContextTokens))})</text>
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
            ? `<div class="hint-note">固定底座包含内置 System Prompt + 工具 Schema + ${esc(hintParts.join(' · '))}</div>`
            : '';
        return `
          <div class="cat-row">
            <div class="cat-head">
              <div class="cat-name">
                <span class="swatch" style="background:${esc(c.color)}"></span>
                <span class="cat-title" title="${esc(c.label)}">${esc(c.label)}</span>
              </div>
              <div class="cat-metrics">
                ${esc(fmtTok(c.tokens))}
                <span>${c.shareOfContextPct}% · ${c.count}项</span>
              </div>
            </div>
            <div class="mini-track">
              <div class="mini-fill" style="width:${Math.max(1, Math.min(100, c.shareOfContextPct))}%;background:${esc(c.color)}"></div>
            </div>
            ${baselineExtra}
          </div>
        `;
      })
      .join('');
    return `<div class="list">${rows || '<div class="empty">暂无分类数据</div>'}</div>`;
  }

  if (state.activeTab === 'tools') {
    const tools = data.byTool || [];
    if (!tools.length) {
      return '<div class="empty">当前上下文窗口中暂无工具调用</div>';
    }
    const maxTok = Math.max(...tools.map((t) => t.tokens), 1);
    const rows = tools
      .map((t) => {
        const w = Math.max(2, Math.round((t.tokens / maxTok) * 100));
        return `
          <div class="cat-row">
            <div class="cat-head">
              <div class="cat-name">
                <span class="swatch" style="background:#0ea5e9"></span>
                <span class="cat-title" style="font-family:var(--mono)">${esc(t.name)}</span>
              </div>
              <div class="cat-metrics">
                ${esc(fmtTok(t.tokens))}
                <span>${t.shareOfContextPct}% · ${t.calls}次</span>
              </div>
            </div>
            <div class="mini-track">
              <div class="mini-fill" style="width:${w}%;background:#0ea5e9"></div>
            </div>
          </div>
        `;
      })
      .join('');
    return `<div class="list">${rows}</div>`;
  }

  if (state.activeTab === 'items') {
    const items = data.topItems || [];
    if (!items.length) {
      return '<div class="empty">当前上下文窗口中暂无步骤记录</div>';
    }
    const rows = items
      .map((it, idx) => {
        const key = `${it.stepIndex}-${idx}`;
        const isOpen = state.expandedSteps.has(key);
        const color = CAT_COLORS[it.category] || '#64748b';
        return `
          <div class="item-row ${isOpen ? 'open' : ''}" data-item-key="${esc(key)}">
            <div class="item-top">
              <div class="item-left">
                <span class="swatch" style="background:${color}"></span>
                <span class="step-pill">#${it.stepIndex}</span>
                <span class="item-label" title="${esc(it.label)}">${esc(it.label)}</span>
              </div>
              <div class="cat-metrics">
                ${esc(fmtTok(it.tokens))}
                <span>${it.shareOfContextPct}%</span>
              </div>
            </div>
            <div class="item-preview">${esc(it.preview || '(无文本预览)')}\n\n[字符数: ${fmtExact(it.chars)} · 校准后约 ${fmtExact(it.tokens)} tokens]</div>
          </div>
        `;
      })
      .join('');
    return `<div class="list">${rows}</div>`;
  }

  return renderTimelineSvg(data.timeline, data.summary.maxContextTokens);
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  const data = state.data;
  if (!data) {
    root.innerHTML = `<div class="empty">${state.error ? esc(state.error) : '正在加载当前会话的上下文占用…'}</div>`;
    return;
  }

  const sessions = data.sessions || [];
  const optionsHtml = sessions
    .map((s) => {
      const selected = s.id === data.conversationId ? 'selected' : '';
      const activeMark = s.isActive ? '● ' : '';
      const shortTitle = s.title.length > 36 ? s.title.slice(0, 36) + '…' : s.title;
      return `<option value="${esc(s.id)}" ${selected}>${activeMark}${esc(shortTitle)} (${fmtTok(s.currentContextTokens)} · ${s.usagePct}%)</option>`;
    })
    .join('');

  if (!data.ok) {
    root.innerHTML = `
      <div class="topbar">
        <select class="session-select" id="sessionSelect">${optionsHtml}</select>
        <button class="btn" id="refreshBtn">刷新</button>
      </div>
      <div class="card"><div class="empty">${esc(data.error || '无法读取会话日志')}</div></div>
    `;
    bindEvents();
    return;
  }

  const s = data.summary;
  const cats = data.categories || [];

  // Stacked segments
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
      <div class="limit-editor">
        <span>设置 <code>${esc(data.model)}</code> 窗口上限：</span>
        <input type="number" id="limitInput" value="${s.maxContextTokens}" min="4096" step="1000" />
        <button class="preset-btn" data-preset="128000">128K</button>
        <button class="preset-btn" data-preset="200000">200K</button>
        <button class="preset-btn" data-preset="1000000">1M</button>
        <button class="preset-btn" data-preset="2000000">2M</button>
        <button class="btn" id="saveLimitBtn">保存</button>
        <button class="btn" id="cancelLimitBtn">取消</button>
      </div>
    `
    : '';

  root.innerHTML = `
    <div class="topbar">
      <select class="session-select" id="sessionSelect" title="切换会话">
        ${optionsHtml || `<option value="${esc(data.conversationId)}">${esc(data.title)}</option>`}
      </select>
      <button class="btn" id="refreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? '刷新中…' : '↻ 刷新'}</button>
      <button class="btn ${state.autoRefresh ? 'active' : ''}" id="autoBtn" title="每 4 秒自动刷新">
        <span class="dot-live"></span>实时
      </button>
    </div>

    <div class="card">
      <div class="hero-top">
        <div class="hero-nums">
          <span class="hero-primary" title="${fmtExact(s.currentContextTokens)} tokens">${esc(fmtTok(s.currentContextTokens))}</span>
          <span class="hero-slash">/</span>
          <button class="limit-btn" id="editLimitBtn" title="点击修改该模型的上下文窗口上限">${esc(fmtTok(s.maxContextTokens))} ✎</button>
        </div>
        <span class="badge ${usageBadgeClass(s.usagePct)}">${s.usagePct}% 已用</span>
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
        <span>上下文构成分布</span>
        <div class="mode-switch">
          <button class="${state.barMode === 'context' ? 'active' : ''}" data-barmode="context">占当前</button>
          <button class="${state.barMode === 'window' ? 'active' : ''}" data-barmode="window">占总窗口</button>
        </div>
      </div>
      <div class="stacked-track">${stackedSegs}</div>

      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-label">缓存命中率</div>
          <div class="kpi-val">${s.cacheHitRate}%</div>
          <div class="kpi-sub">Cache ${esc(fmtTok(s.cacheReadTokens))}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">新增未缓存</div>
          <div class="kpi-val">${esc(fmtTok(s.uncachedInputTokens))}</div>
          <div class="kpi-sub">最近一轮 Input</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">模型输出</div>
          <div class="kpi-val">${esc(fmtTok(s.lastOutputTokens))}</div>
          <div class="kpi-sub">累计 ${esc(fmtTok(s.cumulativeOutputTokens))}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">调用轮次</div>
          <div class="kpi-val">${s.activeWindowTurns}</div>
          <div class="kpi-sub">${s.pendingDeltaTokens > 0 ? `待发送 +${fmtTok(s.pendingDeltaTokens)}` : `总计 ${s.totalTurns} 轮`}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="tabs">
        <button class="tab ${state.activeTab === 'categories' ? 'active' : ''}" data-tab="categories">分类拆解</button>
        <button class="tab ${state.activeTab === 'tools' ? 'active' : ''}" data-tab="tools">工具排行 (${(data.byTool || []).length})</button>
        <button class="tab ${state.activeTab === 'items' ? 'active' : ''}" data-tab="items">最大步骤 (${(data.topItems || []).length})</button>
        <button class="tab ${state.activeTab === 'timeline' ? 'active' : ''}" data-tab="timeline">增长曲线</button>
      </div>
      ${renderTabBody(data)}
    </div>

    <div class="footer-note">
      总占用与缓存命中来自官方模型日志真实计数 · 分项基于 ${data.isFullTranscript ? '完整轨迹' : '精简轨迹'} 按每轮真实增量校准
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  const select = document.getElementById('sessionSelect');
  if (select) {
    select.addEventListener('change', (e) => {
      state.selectedSessionId = e.target.value;
      state.expandedSteps.clear();
      fetchBreakdown(state.selectedSessionId);
    });
  }

  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => fetchBreakdown(state.selectedSessionId));
  }

  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) {
    autoBtn.addEventListener('click', toggleAutoRefresh);
  }

  const editLimitBtn = document.getElementById('editLimitBtn');
  if (editLimitBtn) {
    editLimitBtn.addEventListener('click', () => {
      state.editingLimit = !state.editingLimit;
      render();
    });
  }

  const cancelLimitBtn = document.getElementById('cancelLimitBtn');
  if (cancelLimitBtn) {
    cancelLimitBtn.addEventListener('click', () => {
      state.editingLimit = false;
      render();
    });
  }

  const saveLimitBtn = document.getElementById('saveLimitBtn');
  if (saveLimitBtn && state.data) {
    saveLimitBtn.addEventListener('click', () => {
      const input = document.getElementById('limitInput');
      if (input && input.value) {
        saveModelLimit(state.data.model, input.value);
      }
    });
  }

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById('limitInput');
      if (input) input.value = btn.getAttribute('data-preset');
    });
  });

  document.querySelectorAll('[data-barmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.barMode = btn.getAttribute('data-barmode');
      render();
    });
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.getAttribute('data-tab');
      render();
    });
  });

  document.querySelectorAll('[data-item-key]').forEach((el) => {
    el.addEventListener('click', () => {
      const key = el.getAttribute('data-item-key');
      if (state.expandedSteps.has(key)) state.expandedSteps.delete(key);
      else state.expandedSteps.add(key);
      el.classList.toggle('open');
    });
  });
}

let hostDelivered = false;
let fallbackTimer = null;

// Register handlers BEFORE connect() so no initial notification is missed.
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
  if (result && result.structuredContent) {
    state.data = result.structuredContent;
    if (state.data.conversationId) {
      state.selectedSessionId = state.data.conversationId;
    }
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
      }, 450);
    }
  } catch (err) {
    state.error = `初始化失败: ${err?.message || String(err)}`;
    render();
  }
}

init();
