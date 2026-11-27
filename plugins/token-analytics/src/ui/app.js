import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Token Analytics', version: '1.0.0' }, {});

const state = {
  data: null,
  granularity: 'day', // 'day' | 'week' | 'month' | 'year'
  selectedBucket: null,
  heatmapMetric: 'tokens', // 'tokens' | 'cost' | 'sessions'
  heatmapYear: null,
  chartMode: 'tokens', // 'tokens' | 'cost'
  detailTab: 'models', // 'models' | 'periods'
  showPricing: false,
  loading: false,
  savingPricing: false,
  error: null,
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
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(2)}K`;
  return String(Math.round(v));
}

function fmtExact(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtMoney(usd, pricing) {
  const p = pricing || state.data?.pricing || { currency: 'CNY', usdToCny: 7.25 };
  const val = p.currency === 'CNY' ? Number(usd || 0) * p.usdToCny : Number(usd || 0);
  const sym = p.currency === 'CNY' ? '¥' : '$';
  if (val >= 1000) return `${sym}${val.toFixed(0)}`;
  if (val >= 100) return `${sym}${val.toFixed(1)}`;
  if (val >= 0.01 || val === 0) return `${sym}${val.toFixed(2)}`;
  return `${sym}${val.toFixed(4)}`;
}

function fmtSec(val) {
  if (val === null || val === undefined) return '—';
  return `${Number(val).toFixed(1)}s`;
}

function fmtSpeed(val) {
  if (val === null || val === undefined) return '—';
  return `${Number(val).toFixed(1)}`;
}

async function loadAnalytics(overrides = {}) {
  if (state.loading) return;
  if ('granularity' in overrides) state.granularity = overrides.granularity;
  if ('selectedBucket' in overrides) state.selectedBucket = overrides.selectedBucket;
  if ('heatmapYear' in overrides) state.heatmapYear = overrides.heatmapYear;

  state.loading = true;
  render();
  try {
    const args = { granularity: state.granularity };
    if (state.selectedBucket) args.bucket = state.selectedBucket;
    if (state.heatmapYear) args.heatmap_year = state.heatmapYear;
    const res = await app.callServerTool({
      name: 'app_get_analytics',
      arguments: args,
    });
    if (res && res.structuredContent) {
      state.data = res.structuredContent;
      state.granularity = state.data.granularity || state.granularity;
      state.error = null;
    }
  } catch (err) {
    state.error = err?.message || String(err);
  } finally {
    state.loading = false;
    render();
  }
}

async function savePricingConfig(patch) {
  if (state.savingPricing) return;
  state.savingPricing = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_save_pricing',
      arguments: {
        ...patch,
        granularity: state.granularity,
        bucket: state.selectedBucket || undefined,
      },
    });
    if (res && res.structuredContent) {
      state.data = res.structuredContent;
      // Re-fetch with current heatmapYear if set
      if (state.heatmapYear) {
        state.savingPricing = false;
        await loadAnalytics();
        return;
      }
    }
  } catch (err) {
    state.error = err?.message || String(err);
  } finally {
    state.savingPricing = false;
    render();
  }
}

function getHeatmapValue(day) {
  if (state.heatmapMetric === 'cost') return day.totalCostUsd || 0;
  if (state.heatmapMetric === 'sessions') return day.sessions || 0;
  return day.totalTokens || 0;
}

function renderHeatmap(data) {
  const hm = data.heatmap;
  const days = hm?.days || [];
  if (!days.length) return '<div class="empty">暂无历史活动记录</div>';

  const vals = days.map(getHeatmapValue).filter((v) => v > 0).sort((a, b) => a - b);
  const q1 = vals.length ? vals[Math.floor(vals.length * 0.25)] : 1;
  const q2 = vals.length ? vals[Math.floor(vals.length * 0.5)] : 2;
  const q3 = vals.length ? vals[Math.floor(vals.length * 0.8)] : 3;

  function levelColor(v) {
    if (v <= 0) return 'var(--hm-0)';
    if (v <= q1) return 'var(--hm-1)';
    if (v <= q2) return 'var(--hm-2)';
    if (v <= q3) return 'var(--hm-3)';
    return 'var(--hm-4)';
  }

  // Group into week columns (each column starts on Sunday)
  const cell = 11;
  const gap = 3;
  const step = cell + gap;
  const padL = 26;
  const padT = 18;

  const firstDow = days[0].dow;
  const totalSlots = firstDow + days.length;
  const numWeeks = Math.ceil(totalSlots / 7);
  const svgW = padL + numWeeks * step + 6;
  const svgH = padT + 7 * step + 4;

  const monthLabels = [];
  let lastMonth = -1;
  const cells = [];

  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    const slot = firstDow + i;
    const col = Math.floor(slot / 7);
    const row = slot % 7;
    const x = padL + col * step;
    const y = padT + row * step;

    if (d.month !== lastMonth && (row === 0 || i === 0 || d.day <= 7)) {
      const prevCol = monthLabels.length ? monthLabels[monthLabels.length - 1].col : -10;
      if (col - prevCol >= 3) {
        monthLabels.push({ col, x, label: `${d.month}月` });
      }
      lastMonth = d.month;
    }

    const v = getHeatmapValue(d);
    const isSel = state.selectedBucket === d.date;
    const tip = `${d.date} | ${fmtExact(d.totalTokens)} tokens | ${fmtMoney(d.totalCostUsd, data.pricing)} | ${d.sessions} 会话 (${d.turns} 轮)`;
    cells.push(
      `<rect class="hm-cell ${isSel ? 'selected' : ''}" data-hm-date="${esc(d.date)}" x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${levelColor(v)}"><title>${esc(tip)}</title></rect>`
    );
  }

  const dowLabels = [
    { row: 1, text: '一' },
    { row: 3, text: '三' },
    { row: 5, text: '五' },
  ]
    .map(
      (l) =>
        `<text x="18" y="${padT + l.row * step + 9}" text-anchor="end" fill="var(--text-dim)" font-size="9.5">${l.text}</text>`
    )
    .join('');

  const monthHtml = monthLabels
    .map((m) => `<text x="${m.x}" y="12" fill="var(--text-muted)" font-size="10">${esc(m.label)}</text>`)
    .join('');

  const activeDaysInRange = days.filter((d) => d.totalTokens > 0).length;

  return `
    <div class="hm-scroll">
      <svg width="${svgW}" height="${svgH}" style="display:block">
        ${monthHtml}
        ${dowLabels}
        ${cells.join('')}
      </svg>
    </div>
    <div class="hm-footer">
      <span>${esc(hm.startDate)} ~ ${esc(hm.endDate)} · 活跃 <b>${activeDaysInRange}</b> 天 · 当前连续 <b>${data.streak.current}</b> 天（最长 ${data.streak.longest} 天）</span>
      <span class="hm-legend">
        少
        <span class="hm-swatch" style="background:var(--hm-0)"></span>
        <span class="hm-swatch" style="background:var(--hm-1)"></span>
        <span class="hm-swatch" style="background:var(--hm-2)"></span>
        <span class="hm-swatch" style="background:var(--hm-3)"></span>
        <span class="hm-swatch" style="background:var(--hm-4)"></span>
        多
      </span>
    </div>
  `;
}

function renderBarChart(data) {
  const series = data.series || [];
  if (!series.length) return '<div class="empty">暂无周期数据</div>';

  const width = 680;
  const height = 204;
  const padL = 56;
  const padR = 22;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const isCost = state.chartMode === 'cost';
  const fx = data.pricing.currency === 'CNY' ? data.pricing.usdToCny : 1;

  const totals = series.map((b) => (isCost ? b.totalCostUsd * fx : b.totalTokens));
  const maxVal = Math.max(...totals, isCost ? 0.1 : 1000);
  const yMax = maxVal * 1.15;

  const colW = plotW / series.length;
  const barW = Math.max(5, Math.min(34, colW * 0.66));

  const yTicks = [0, 0.5, 1].map((r) => {
    const val = yMax * r;
    const y = padT + plotH - r * plotH;
    const label = isCost
      ? `${data.pricing.currency === 'CNY' ? '¥' : '$'}${val >= 10 ? val.toFixed(0) : val.toFixed(2)}`
      : fmtTok(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="var(--border-soft)" stroke-dasharray="${r === 0 ? '' : '3 3'}" />
      <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--text-dim)" font-size="10" font-family="var(--mono)">${esc(label)}</text>
    `;
  });

  // Compute collision-free X-axis tick indices based on actual pixel spacing in viewBox
  const n = series.length;
  const maxLabelChars = Math.max(...series.map((b) => String(b.label || '').length), 5);
  const minLabelGap = Math.max(48, maxLabelChars * 7.5 + 14);
  const tickIndices = new Set();
  if (n > 0) {
    tickIndices.add(0);
    if (n > 1) {
      const lastIdx = n - 1;
      const lastCx = padL + lastIdx * colW + colW / 2;
      const firstCx = padL + colW / 2;
      if (lastCx - firstCx >= minLabelGap * 0.7) {
        tickIndices.add(lastIdx);
      }
      let prevCx = firstCx;
      for (let i = 1; i < lastIdx; i++) {
        const cx = padL + i * colW + colW / 2;
        if (cx - prevCx >= minLabelGap && lastCx - cx >= minLabelGap) {
          tickIndices.add(i);
          prevCx = cx;
        }
      }
    }
  }

  const clipDefs = [];
  const bars = series
    .map((b, i) => {
      const cx = padL + i * colW + colW / 2;
      const x = cx - barW / 2;
      const isSel = state.selectedBucket === b.key;

      let stackSvg = '';
      if (isCost) {
        const val = b.totalCostUsd * fx;
        const h = (val / yMax) * plotH;
        const y = padT + plotH - h;
        stackSvg = h > 0 ? `<rect class="bar-rect" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="#f59e0b" />` : '';
      } else {
        const hCache = (b.cacheReadTokens / yMax) * plotH;
        const hIn = (b.inputTokens / yMax) * plotH;
        const hOut = (b.outputTokens / yMax) * plotH;
        const totalH = hCache + hIn + hOut;
        if (totalH > 0) {
          const yCache = padT + plotH - hCache;
          const yIn = yCache - hIn;
          const yOut = yIn - hOut;
          const clipId = `bar-clip-${i}`;
          const r = Math.min(3, barW / 2, totalH / 2);
          clipDefs.push(
            `<clipPath id="${clipId}"><rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${(totalH + r).toFixed(1)}" rx="${r.toFixed(1)}" /></clipPath>`
          );
          stackSvg = `
            <g class="bar-rect" clip-path="url(#${clipId})">
              ${hCache > 0 ? `<rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${hCache.toFixed(1)}" fill="#10b981" />` : ''}
              ${hIn > 0 ? `<rect x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hIn.toFixed(1)}" fill="#38bdf8" />` : ''}
              ${hOut > 0 ? `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOut.toFixed(1)}" fill="#8b5cf6" />` : ''}
            </g>
          `;
        }
      }

      const showTick = tickIndices.has(i);
      const anchor = i === 0 && n > 2 ? 'start' : i === n - 1 && n > 2 ? 'end' : 'middle';
      const labelX = anchor === 'start' ? Math.max(padL, cx - barW / 2) : anchor === 'end' ? Math.min(width - 4, cx + barW / 2) : cx;
      const xLabel = showTick
        ? `<text x="${labelX.toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" fill="var(--text-dim)" font-size="10" font-family="var(--mono)">${esc(b.label)}</text>`
        : '';

      const tip = `${b.key} | 总计 ${fmtExact(b.totalTokens)} tok (输入 ${fmtTok(b.inputTokens)} / 缓存 ${fmtTok(b.cacheReadTokens)} / 输出 ${fmtTok(b.outputTokens)}) | 费用 ${fmtMoney(b.totalCostUsd, data.pricing)} | ${b.sessions} 会话`;

      return `
        <g class="bar-col ${isSel ? 'selected' : ''}" data-bucket-key="${esc(b.key)}">
          <title>${esc(tip)}</title>
          <rect class="bar-hit" x="${(padL + i * colW).toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${plotH}" rx="4" fill="transparent" />
          ${stackSvg}
          ${xLabel}
        </g>
      `;
    })
    .join('');

  const legend = isCost
    ? `<span class="leg-item"><span class="leg-dot" style="background:#f59e0b"></span>预估费用 (${data.pricing.currency})</span>`
    : `
      <span class="leg-item"><span class="leg-dot" style="background:#10b981"></span>缓存读取 (Cache Read)</span>
      <span class="leg-item"><span class="leg-dot" style="background:#38bdf8"></span>新增输入 (Input)</span>
      <span class="leg-item"><span class="leg-dot" style="background:#8b5cf6"></span>模型输出 (Output)</span>
    `;

  return `
    <div class="chart-legend">${legend}</div>
    <svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;overflow:visible">
      <defs>${clipDefs.join('')}</defs>
      ${yTicks.join('')}
      ${bars}
    </svg>
  `;
}

function renderPricingEditor(data) {
  if (!state.showPricing) return '';
  const p = data.pricing;
  const modelsToEdit = [...new Set([...(data.seenModels || []), 'default'])];

  const rows = modelsToEdit
    .map((m) => {
      const rate = p.models[m] || p.models.default || { input: 2, cacheRead: 0.2, output: 12 };
      return `
        <div class="pricing-row" data-price-model="${esc(m)}">
          <span class="model-name" title="${esc(m)}">${esc(m)}</span>
          <input type="number" step="0.01" min="0" data-field="input" value="${rate.input}" />
          <input type="number" step="0.01" min="0" data-field="cacheRead" value="${rate.cacheRead}" />
          <input type="number" step="0.01" min="0" data-field="output" value="${rate.output}" />
        </div>
      `;
    })
    .join('');

  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">价格与汇率配置（美元 / 百万 Token）</div>
        <div class="actions">
          <button class="btn btn-primary" id="savePricingBtn" ${state.savingPricing ? 'disabled' : ''}>${state.savingPricing ? '保存中…' : '保存并重算'}</button>
          <button class="btn" id="closePricingBtn">收起</button>
        </div>
      </div>
      <div class="fx-row">
        <span>USD → CNY 汇率：</span>
        <input type="number" id="fxInput" step="0.01" min="0.1" value="${p.usdToCny}" />
        <span class="card-sub">单价均为 $/1M tokens，可按你的实际账单或 API 费率随时调整</span>
      </div>
      <div class="pricing-grid">
        <div class="pricing-row" style="font-size:11px;color:var(--text-muted);font-weight:600">
          <span>模型名称</span>
          <span>Input $/1M</span>
          <span>Cache $/1M</span>
          <span>Output $/1M</span>
        </div>
        ${rows}
      </div>
    </div>
  `;
}

function renderDetailSection(data) {
  if (state.detailTab === 'models') {
    const models = data.summary.byModel || [];
    if (!models.length) return '<div class="empty">当前筛选时段暂无模型调用</div>';
    const rows = models
      .map((m) => {
        return `
          <tr>
            <td>
              <div class="model-name">${esc(m.model)}</div>
              <div class="mini-bar"><div class="mini-bar-fill" style="width:${Math.max(2, m.sharePct)}%"></div></div>
            </td>
            <td class="mono">${m.sessions} / ${m.turns}</td>
            <td class="mono" title="输入 ${fmtExact(m.inputTokens)} / 缓存 ${fmtExact(m.cacheReadTokens)} / 输出 ${fmtExact(m.outputTokens)}">${fmtTok(m.totalTokens)}</td>
            <td class="mono">${m.cacheHitRate}%</td>
            <td class="mono">${fmtSpeed(m.weightedSpeedTps)} <span style="color:var(--text-dim)">tok/s</span></td>
            <td class="mono">${fmtSec(m.estTtftSec)} / ${fmtSec(m.p50LatencySec)}</td>
            <td class="mono" style="font-weight:600">${fmtMoney(m.totalCostUsd, data.pricing)}</td>
          </tr>
        `;
      })
      .join('');
    return `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>模型</th>
              <th>会话 / 轮次</th>
              <th>总 Token</th>
              <th>缓存命中</th>
              <th>输出速度</th>
              <th>首字(估) / P50</th>
              <th>估算费用</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  // Period table (non-zero buckets in reverse chronological order)
  const nonEmpty = [...(data.series || [])].filter((b) => b.totalTokens > 0).reverse();
  if (!nonEmpty.length) return '<div class="empty">当前周期暂无消耗记录</div>';
  const rows = nonEmpty
    .map((b) => {
      const sel = state.selectedBucket === b.key ? 'selected-row' : '';
      return `
        <tr class="clickable ${sel}" data-bucket-key="${esc(b.key)}">
          <td class="mono" style="font-weight:600">${esc(b.key)}</td>
          <td class="mono">${b.sessions} / ${b.turns}</td>
          <td class="mono">${fmtTok(b.inputTokens)}</td>
          <td class="mono">${fmtTok(b.cacheReadTokens)}</td>
          <td class="mono">${fmtTok(b.outputTokens)}</td>
          <td class="mono" style="font-weight:600">${fmtTok(b.totalTokens)}</td>
          <td class="mono">${fmtSpeed(b.weightedSpeedTps)} tok/s</td>
          <td class="mono">${fmtSec(b.estTtftSec)}</td>
          <td class="mono" style="font-weight:600">${fmtMoney(b.totalCostUsd, data.pricing)}</td>
        </tr>
      `;
    })
    .join('');
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>时段</th>
            <th>会话 / 轮次</th>
            <th>新增输入</th>
            <th>缓存读取</th>
            <th>输出</th>
            <th>总 Token</th>
            <th>输出速度</th>
            <th>首字(估)</th>
            <th>估算费用</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  const data = state.data;
  if (!data) {
    root.innerHTML = `<div class="empty">${state.error ? esc(state.error) : '正在汇总全部会话的 Token 用量与性能指标…'}</div>`;
    return;
  }

  const s = data.summary;
  const q = data.quickPeriods;
  const p = data.pricing;

  const granLabels = { day: '按天', week: '按周', month: '按月', year: '按年' };
  const yearOpts = [
    `<option value="" ${!state.heatmapYear ? 'selected' : ''}>近 52 周</option>`,
    ...(data.availableYears || []).map(
      (y) => `<option value="${y}" ${state.heatmapYear === y ? 'selected' : ''}>${y} 年</option>`
    ),
  ].join('');

  root.innerHTML = `
    <div class="toolbar">
      <div class="seg-group">
        ${['day', 'week', 'month', 'year']
          .map(
            (g) =>
              `<button class="seg-btn ${state.granularity === g ? 'active' : ''}" data-gran="${g}">${granLabels[g]}</button>`
          )
          .join('')}
      </div>
      <div class="actions">
        <div class="seg-group">
          <button class="seg-btn ${p.currency === 'CNY' ? 'active' : ''}" data-currency="CNY">¥ CNY</button>
          <button class="seg-btn ${p.currency === 'USD' ? 'active' : ''}" data-currency="USD">$ USD</button>
        </div>
        <button class="btn ${state.showPricing ? 'active' : ''}" id="togglePricingBtn">⚙ 单价</button>
        <button class="btn" id="refreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? '刷新中…' : '↻ 刷新'}</button>
      </div>
    </div>

    ${renderPricingEditor(data)}

    <div class="quick-grid">
      <div class="quick-card" data-quick="today">
        <div class="quick-label"><span>今日</span><span>${q.today.sessions} 会话</span></div>
        <div class="quick-val">${esc(fmtTok(q.today.totalTokens))}</div>
        <div class="quick-sub">${esc(fmtMoney(q.today.totalCostUsd, p))} · ${q.today.turns} 轮</div>
      </div>
      <div class="quick-card" data-quick="week">
        <div class="quick-label"><span>本周</span><span>${q.week.sessions} 会话</span></div>
        <div class="quick-val">${esc(fmtTok(q.week.totalTokens))}</div>
        <div class="quick-sub">${esc(fmtMoney(q.week.totalCostUsd, p))} · ${q.week.turns} 轮</div>
      </div>
      <div class="quick-card" data-quick="month">
        <div class="quick-label"><span>本月</span><span>${q.month.sessions} 会话</span></div>
        <div class="quick-val">${esc(fmtTok(q.month.totalTokens))}</div>
        <div class="quick-sub">${esc(fmtMoney(q.month.totalCostUsd, p))} · ${q.month.turns} 轮</div>
      </div>
      <div class="quick-card" data-quick="year">
        <div class="quick-label"><span>今年</span><span>${q.year.sessions} 会话</span></div>
        <div class="quick-val">${esc(fmtTok(q.year.totalTokens))}</div>
        <div class="quick-sub">${esc(fmtMoney(q.year.totalCostUsd, p))} · ${q.year.turns} 轮</div>
      </div>
    </div>

    ${
      state.selectedBucket
        ? `<div class="scope-bar">
             <span>当前下钻筛选：<b>${esc(data.scopeLabel)}</b>（再次点击或清除可恢复全部统计）</span>
             <button class="btn" id="clearScopeBtn">查看全部</button>
           </div>`
        : ''
    }

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label"><span>总 Token 消耗</span><span>${esc(data.scopeLabel)}</span></div>
        <div class="kpi-val" title="${fmtExact(s.totalTokens)}">${esc(fmtTok(s.totalTokens))}</div>
        <div class="kpi-sub">入 ${fmtTok(s.inputTokens)} · 缓 ${fmtTok(s.cacheReadTokens)} · 出 ${fmtTok(s.outputTokens)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>估算费用 (${p.currency})</span><span>命中 ${s.cacheHitRate}%</span></div>
        <div class="kpi-val">${esc(fmtMoney(s.totalCostUsd, p))}</div>
        <div class="kpi-sub kpi-green">缓存已省 ${esc(fmtMoney(s.cacheSavingsUsd, p))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>会话数量</span><span>${s.activeDays} 活跃天</span></div>
        <div class="kpi-val">${s.sessions}</div>
        <div class="kpi-sub">${s.turns} 次调用 · 均 ${s.sessions ? fmtTok(s.totalTokens / s.sessions) : 0}/会话</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>Token 输出速度</span><span>有效速率</span></div>
        <div class="kpi-val">${esc(fmtSpeed(s.weightedSpeedTps))} <span style="font-size:12px;font-weight:500">tok/s</span></div>
        <div class="kpi-sub">中位数 ${fmtSpeed(s.medianSpeedTps)} tok/s (${s.timedSamples} 样本)</div>
      </div>
      <div class="kpi" title="Antigravity 日志未直接暴露流式首字时间戳，此值基于短输出轮次(≤120 tok)中位数与回归截距估算，含模型初始思考时间">
        <div class="kpi-label"><span>首字延迟 (TTFT)</span><span class="tag-est">估算</span></div>
        <div class="kpi-val">${esc(fmtSec(s.estTtftSec))}</div>
        <div class="kpi-sub">含初始思考 · 短轮次推算</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>单轮响应耗时</span><span>端到端</span></div>
        <div class="kpi-val">${esc(fmtSec(s.p50LatencySec))} <span style="font-size:11px;font-weight:500;color:var(--text-muted)">P50</span></div>
        <div class="kpi-sub">P90 ${fmtSec(s.p90LatencySec)}${s.hookTimingCount > 0 ? ` · ${s.hookTimingCount}ms级` : ''}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">Token 消耗热力图 <span class="card-sub">点击任意格子下钻单日详情</span></div>
        <div class="actions">
          <div class="seg-group">
            <button class="seg-btn ${state.heatmapMetric === 'tokens' ? 'active' : ''}" data-hm-metric="tokens">Token</button>
            <button class="seg-btn ${state.heatmapMetric === 'cost' ? 'active' : ''}" data-hm-metric="cost">费用</button>
            <button class="seg-btn ${state.heatmapMetric === 'sessions' ? 'active' : ''}" data-hm-metric="sessions">会话</button>
          </div>
          <select class="select-sm" id="hmYearSelect">${yearOpts}</select>
        </div>
      </div>
      ${renderHeatmap(data)}
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">${granLabels[state.granularity]}趋势分布 <span class="card-sub">点击柱子筛选对应时段</span></div>
        <div class="seg-group">
          <button class="seg-btn ${state.chartMode === 'tokens' ? 'active' : ''}" data-chart-mode="tokens">Token 构成</button>
          <button class="seg-btn ${state.chartMode === 'cost' ? 'active' : ''}" data-chart-mode="cost">费用趋势</button>
        </div>
      </div>
      ${renderBarChart(data)}
    </div>

    <div class="card">
      <div class="tabs">
        <button class="tab ${state.detailTab === 'models' ? 'active' : ''}" data-dtab="models">模型明细 (${(s.byModel || []).length})</button>
        <button class="tab ${state.detailTab === 'periods' ? 'active' : ''}" data-dtab="periods">${granLabels[state.granularity]}明细表</button>
      </div>
      ${renderDetailSection(data)}
    </div>

    <div class="footnote">
      统计口径：本地时区 (${esc(data.timezone)}) · Token 与会话数读取自全部 Antigravity 本地会话日志 · 费用按可自定义模型参考单价换算 · 首字延迟因宿主未暴露原生流式首字事件，采用短输出轮次与回归截距估算（含思考时间），输出速度与单轮耗时基于真实时间戳与毫秒级 Hook 统计。
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll('[data-gran]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = btn.getAttribute('data-gran');
      loadAnalytics({ granularity: g, selectedBucket: null });
    });
  });

  document.querySelectorAll('[data-currency]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const currency = btn.getAttribute('data-currency');
      if (state.data && state.data.pricing.currency !== currency) {
        savePricingConfig({ currency });
      }
    });
  });

  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => loadAnalytics());

  const togglePricingBtn = document.getElementById('togglePricingBtn');
  if (togglePricingBtn) {
    togglePricingBtn.addEventListener('click', () => {
      state.showPricing = !state.showPricing;
      render();
    });
  }

  const closePricingBtn = document.getElementById('closePricingBtn');
  if (closePricingBtn) {
    closePricingBtn.addEventListener('click', () => {
      state.showPricing = false;
      render();
    });
  }

  const savePricingBtn = document.getElementById('savePricingBtn');
  if (savePricingBtn) {
    savePricingBtn.addEventListener('click', () => {
      const fx = Number(document.getElementById('fxInput')?.value || 7.25);
      const models = {};
      document.querySelectorAll('[data-price-model]').forEach((row) => {
        const m = row.getAttribute('data-price-model');
        const input = Number(row.querySelector('[data-field="input"]')?.value ?? 0);
        const cacheRead = Number(row.querySelector('[data-field="cacheRead"]')?.value ?? 0);
        const output = Number(row.querySelector('[data-field="output"]')?.value ?? 0);
        if (m) models[m] = { input, cacheRead, output };
      });
      state.showPricing = false;
      savePricingConfig({ usdToCny: fx, models });
    });
  }

  const clearScopeBtn = document.getElementById('clearScopeBtn');
  if (clearScopeBtn) {
    clearScopeBtn.addEventListener('click', () => loadAnalytics({ selectedBucket: null }));
  }

  document.querySelectorAll('[data-quick]').forEach((el) => {
    el.addEventListener('click', () => {
      const mode = el.getAttribute('data-quick');
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      if (mode === 'today') {
        const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        loadAnalytics({ granularity: 'day', selectedBucket: key });
      } else if (mode === 'week') {
        loadAnalytics({ granularity: 'week', selectedBucket: null });
      } else if (mode === 'month') {
        const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
        loadAnalytics({ granularity: 'month', selectedBucket: key });
      } else if (mode === 'year') {
        loadAnalytics({ granularity: 'year', selectedBucket: String(now.getFullYear()) });
      }
    });
  });

  document.querySelectorAll('[data-hm-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.heatmapMetric = btn.getAttribute('data-hm-metric');
      render();
    });
  });

  const hmYearSelect = document.getElementById('hmYearSelect');
  if (hmYearSelect) {
    hmYearSelect.addEventListener('change', (e) => {
      const val = e.target.value ? Number(e.target.value) : null;
      loadAnalytics({ heatmapYear: val });
    });
  }

  document.querySelectorAll('[data-hm-date]').forEach((cell) => {
    cell.addEventListener('click', () => {
      const dt = cell.getAttribute('data-hm-date');
      const next = state.selectedBucket === dt ? null : dt;
      loadAnalytics({ selectedBucket: next });
    });
  });

  document.querySelectorAll('[data-chart-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartMode = btn.getAttribute('data-chart-mode');
      render();
    });
  });

  document.querySelectorAll('[data-bucket-key]').forEach((el) => {
    el.addEventListener('click', () => {
      const k = el.getAttribute('data-bucket-key');
      const next = state.selectedBucket === k ? null : k;
      loadAnalytics({ selectedBucket: next });
    });
  });

  document.querySelectorAll('[data-dtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.detailTab = btn.getAttribute('data-dtab');
      render();
    });
  });
}

let hostDelivered = false;
let fallbackTimer = null;

// Register handlers BEFORE connect()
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
    state.granularity = state.data.granularity || 'day';
    state.selectedBucket = state.data.selectedBucket || null;
    state.error = null;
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
        if (!state.data && !hostDelivered) loadAnalytics({ granularity: 'day' });
      }, 450);
    }
  } catch (err) {
    state.error = `初始化失败: ${err?.message || String(err)}`;
    render();
  }
}

init();
