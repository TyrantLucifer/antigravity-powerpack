import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const app = new App({ name: 'Change Radar', version: '1.0.0' }, {});

const REVIEW_PRESETS = [
  { id: 'risk', label: '🔍 风险与边界 Review', text: '请重点审查以下改动中的边界条件、并发/幂等风险、错误处理以及潜在回归问题，并给出具体修改建议。' },
  { id: 'test', label: '🧪 补充单元测试', text: '请针对以下改动的关键分支和边界场景，列出缺失的测试用例并补充对应单元测试。' },
  { id: 'refactor', label: '♻️ 架构与简化建议', text: '请审视以下改动是否符合模块化设计，是否存在重复代码或过度耦合，并提出精简重构建议。' },
];

const state = {
  data: null,
  caps: {},
  repoPath: '',
  scope: 'working',
  activeTab: 'overview', // 'overview' | 'files'
  filterMode: 'all', // 'all' | 'ai' | 'high'
  filterModule: null,
  selectedFiles: new Set(),
  expandedDiffs: new Map(), // relPath -> diffData | 'loading'
  reviewPreset: 'risk',
  reviewNote: REVIEW_PRESETS[0].text,
  showAddRepo: false,
  loading: false,
  sendingReview: false,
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

function showToast(msg) {
  state.toast = msg;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toast = '';
    render();
  }, 4000);
  render();
}

async function fetchChanges(overrides = {}) {
  if (state.loading) return;
  if ('repoPath' in overrides) state.repoPath = overrides.repoPath;
  if ('scope' in overrides) state.scope = overrides.scope;

  state.loading = true;
  render();
  try {
    const args = { scope: state.scope };
    if (state.repoPath) args.repo_path = state.repoPath;
    const res = await app.callServerTool({ name: 'app_analyze_changes', arguments: args });
    if (res?.structuredContent) {
      state.data = res.structuredContent;
      if (state.data.repoRoot) state.repoPath = state.data.repoRoot;
      state.filterModule = null;
      state.expandedDiffs.clear();
      // Keep only selections still present
      const valid = new Set((state.data.files || []).map((f) => f.relPath));
      for (const p of [...state.selectedFiles]) {
        if (!valid.has(p)) state.selectedFiles.delete(p);
      }
    }
  } catch (err) {
    showToast(`扫描失败: ${err?.message || err}`);
  } finally {
    state.loading = false;
    render();
  }
}

async function toggleFileDiff(relPath) {
  if (state.expandedDiffs.has(relPath)) {
    state.expandedDiffs.delete(relPath);
    render();
    return;
  }
  state.expandedDiffs.set(relPath, 'loading');
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_file_diff',
      arguments: {
        repo_path: state.data?.repoRoot || '',
        rel_path: relPath,
        scope: state.scope,
      },
    });
    if (res?.structuredContent?.ok) {
      state.expandedDiffs.set(relPath, res.structuredContent);
    } else {
      state.expandedDiffs.delete(relPath);
      showToast('读取 Diff 失败');
    }
  } catch (err) {
    state.expandedDiffs.delete(relPath);
    showToast(`读取 Diff 失败: ${err?.message || err}`);
  }
  render();
}

async function openFileInAuxPane(absPath) {
  try {
    const uri = absPath.startsWith('file://') ? absPath : `file://${encodeURI(absPath)}`;
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
    if (res?.isError) {
      showToast(`当前视图无法直接打开源码（请在右侧辅助栏打开 Change Radar）：${absPath.split('/').pop()}`);
    }
  } catch {
    showToast(`当前视图不支持直接打开文件：${absPath}`);
  }
}

async function dispatchReview(mode) {
  // mode: 'attach' | 'send' | 'copy'
  const selected = [...state.selectedFiles];
  if (!selected.length || state.sendingReview) return;
  state.sendingReview = true;
  render();

  try {
    const pktRes = await app.callServerTool({
      name: 'app_build_review_packet',
      arguments: {
        repo_path: state.data?.repoRoot || '',
        rel_paths: selected,
        scope: state.scope,
        instruction: state.reviewNote,
      },
    });
    const markdown = pktRes?.structuredContent?.markdown;
    if (!markdown) {
      showToast('构建 Review 上下文失败');
      return;
    }

    if (mode === 'copy' || (!state.caps?.updateModelContext && !state.caps?.message)) {
      try {
        await navigator.clipboard.writeText(`${state.reviewNote}\n\n${markdown}`);
        showToast(`已复制 ${selected.length} 个文件的 Review Diff 到剪贴板`);
      } catch {
        showToast('复制到剪贴板失败，请在右侧辅助栏直接挂载到对话');
      }
      return;
    }

    if (state.caps?.updateModelContext) {
      await app.updateModelContext({ content: [{ type: 'text', text: markdown }] });
    }

    if (mode === 'send' && state.caps?.message) {
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `${state.reviewNote}\n\n（已挂载 ${selected.length} 个选中文件的 Diff：${selected.slice(0, 6).join(', ')}${selected.length > 6 ? ' 等' : ''}）`,
          },
        ],
      });
      showToast(`已将 ${selected.length} 个选中文件发送给当前 Agent 进行复核！`);
    } else {
      showToast(`已挂载 ${selected.length} 个文件的 Diff 到当前对话框，发送下条消息即生效！`);
    }
  } catch (err) {
    showToast(`操作失败: ${err?.message || err}`);
  } finally {
    state.sendingReview = false;
    render();
  }
}

function heatBg(heat) {
  if (heat >= 0.75) return 'rgba(239, 68, 68, 0.22)';
  if (heat >= 0.45) return 'rgba(249, 115, 22, 0.22)';
  if (heat >= 0.2) return 'rgba(245, 158, 11, 0.18)';
  return 'rgba(56, 189, 248, 0.14)';
}

function renderDiffLines(diffText) {
  return String(diffText || '')
    .split('\n')
    .map((line) => {
      let cls = 'd-line';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) cls += ' d-meta';
      else if (line.startsWith('@@')) cls += ' d-hunk';
      else if (line.startsWith('+')) cls += ' d-add';
      else if (line.startsWith('-')) cls += ' d-del';
      return `<div class="${cls}">${esc(line)}</div>`;
    })
    .join('');
}

function renderImpactGraph(graph) {
  const nodes = graph?.nodes || [];
  const edges = graph?.edges || [];
  if (!nodes.length) {
    return '<div class="empty">当前范围内暂无可绘制的模块影响图</div>';
  }

  const changed = nodes.filter((n) => n.kind === 'changed');
  const external = nodes.filter((n) => n.kind === 'external');

  const nodeW = 148;
  const nodeH = 42;
  const padX = 16;
  const padY = 16;
  const gapY = 14;

  // Arrange changed modules in 1 or 2 columns, external downstream modules on the right column
  const useTwoChangedCols = changed.length > 6;
  const col1Count = useTwoChangedCols ? Math.ceil(changed.length / 2) : changed.length;
  const col2Count = useTwoChangedCols ? changed.length - col1Count : 0;

  const pos = new Map();
  changed.forEach((n, i) => {
    if (!useTwoChangedCols || i < col1Count) {
      pos.set(n.id, { x: padX, y: padY + i * (nodeH + gapY) });
    } else {
      pos.set(n.id, { x: padX + nodeW + 58, y: padY + (i - col1Count) * (nodeH + gapY) });
    }
  });

  const extX = padX + (useTwoChangedCols ? (nodeW + 58) * 2 : nodeW + 78);
  external.forEach((n, i) => {
    pos.set(n.id, { x: extX, y: padY + i * (nodeH + gapY) });
  });

  const maxRows = Math.max(col1Count, col2Count, external.length, 1);
  const svgW = external.length > 0 ? extX + nodeW + padX : padX * 2 + (useTwoChangedCols ? nodeW * 2 + 58 : nodeW);
  const svgH = padY * 2 + maxRows * (nodeH + gapY) - gapY;

  const edgeSvg = edges
    .map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const x1 = a.x + nodeW;
      const y1 = a.y + nodeH / 2;
      const x2 = b.x;
      const y2 = b.y + nodeH / 2;
      // Same-column edge loops gracefully on left/right side
      let d;
      if (Math.abs(a.x - b.x) < 10) {
        const arcX = a.x + nodeW + 24;
        d = `M ${a.x + nodeW} ${y1} C ${arcX} ${y1}, ${arcX} ${y2}, ${b.x + nodeW} ${y2}`;
      } else if (a.x > b.x) {
        const midX = (a.x + b.x + nodeW) / 2;
        d = `M ${a.x} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${b.x + nodeW} ${y2}`;
      } else {
        const midX = (x1 + x2) / 2;
        d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
      }
      const isCo = e.type === 'co_change';
      const stroke = isCo ? '#a78bfa' : e.type === 'external_ref' ? '#64748b' : '#38bdf8';
      const dash = isCo ? 'stroke-dasharray="4 3"' : e.type === 'external_ref' ? 'stroke-dasharray="2 2"' : '';
      return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${Math.min(3, 1.3 + e.weight * 0.4)}" ${dash} opacity="0.75" />`;
    })
    .join('');

  const nodeSvg = nodes
    .map((n) => {
      const p = pos.get(n.id);
      if (!p) return '';
      const isExt = n.kind === 'external';
      const isSel = state.filterModule === n.id;
      const fill = isExt ? 'var(--bg-card)' : heatBg(n.heat);
      const stroke = isSel
        ? '#f97316'
        : isExt
        ? '#64748b'
        : n.aiFileCount > 0
        ? '#fb923c'
        : '#38bdf8';
      const dash = isExt ? 'stroke-dasharray="4 3"' : '';
      const shortLbl = n.label.length > 19 ? '…' + n.label.slice(-18) : n.label;
      const sub = isExt ? '关联依赖模块' : `${n.fileCount} 文件 · ${n.churn} 行${n.aiFileCount ? ` · AI×${n.aiFileCount}` : ''}`;
      return `
        <g class="g-node" data-mod-node="${isExt ? '' : esc(n.id)}">
          <title>${esc(n.label)} (${sub})</title>
          <rect x="${p.x}" y="${p.y}" width="${nodeW}" height="${nodeH}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${isSel ? 2.2 : 1.3}" ${dash} />
          <text x="${p.x + 9}" y="${p.y + 17}" fill="var(--text)" font-size="11" font-weight="700" font-family="var(--mono)">${esc(shortLbl)}</text>
          <text x="${p.x + 9}" y="${p.y + 32}" fill="var(--text-muted)" font-size="9.5" font-family="var(--mono)">${esc(sub)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="graph-box">
      <div class="graph-legend">
        <span class="leg"><span class="leg-dot" style="background:#fb923c"></span>改动模块（橙框=含 AI 修改）</span>
        <span class="leg"><span class="leg-dot" style="background:#38bdf8"></span>静态 Import 依赖</span>
        <span class="leg"><span class="leg-dot" style="background:#a78bfa"></span>AI 同会话协同改动</span>
        <span class="leg"><span class="leg-dot" style="background:#64748b"></span>下游关联模块</span>
      </div>
      <svg width="${svgW}" height="${svgH}" style="display:block">
        ${edgeSvg}
        ${nodeSvg}
      </svg>
    </div>
  `;
}

function getFilteredFiles(data) {
  return (data.files || []).filter((f) => {
    if (state.filterModule && f.module !== state.filterModule) return false;
    if (state.filterMode === 'ai' && !f.touchedByAi) return false;
    if (state.filterMode === 'high' && f.riskLevel !== 'high') return false;
    return true;
  });
}

function renderReviewBar() {
  const count = state.selectedFiles.size;
  if (!count) return '';
  const canAttach = Boolean(state.caps?.updateModelContext);
  const canSend = Boolean(state.caps?.message);

  return `
    <div class="review-bar">
      <div class="review-top">
        <span><b>已勾选 ${count} 个文件</b> 准备提交复核</span>
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          ${canSend ? `<button class="btn btn-sm btn-primary" id="sendReviewBtn" ${state.sendingReview ? 'disabled' : ''}>🚀 立即让 Agent 复核</button>` : ''}
          ${canAttach ? `<button class="btn btn-sm btn-blue" id="attachReviewBtn" ${state.sendingReview ? 'disabled' : ''}>📌 挂载 Diff 到对话框</button>` : ''}
          <button class="btn btn-sm" id="copyReviewBtn">📋 复制 Diff</button>
          <button class="btn btn-sm" id="clearSelBtn">清空</button>
        </div>
      </div>
      <div class="preset-row">
        ${REVIEW_PRESETS.map(
          (p) =>
            `<button class="preset-pill ${state.reviewPreset === p.id ? 'active' : ''}" data-preset="${p.id}">${p.label}</button>`
        ).join('')}
      </div>
      <input class="note-input" id="reviewNoteInput" value="${esc(state.reviewNote)}" placeholder="自定义复核重点说明…" />
    </div>
  `;
}

function renderFilesSection(data) {
  const files = getFilteredFiles(data);
  const allChecked = files.length > 0 && files.every((f) => state.selectedFiles.has(f.relPath));

  return `
    <div class="card">
      <div class="filter-row">
        <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
          <button class="btn btn-sm ${state.filterMode === 'all' ? 'btn-primary' : ''}" data-fmode="all">全部 (${(data.files || []).length})</button>
          <button class="btn btn-sm ${state.filterMode === 'ai' ? 'btn-primary' : ''}" data-fmode="ai">仅 AI 改动 (${data.summary.aiFilesCount})</button>
          <button class="btn btn-sm ${state.filterMode === 'high' ? 'btn-primary' : ''}" data-fmode="high">高风险 (${data.summary.highRiskCount})</button>
          ${
            state.filterModule
              ? `<button class="btn btn-sm btn-blue" id="clearModFilterBtn">模块: ${esc(state.filterModule)} ✕</button>`
              : ''
          }
        </div>
        ${
          files.length
            ? `<button class="btn btn-sm" id="toggleSelectAllBtn">${allChecked ? '取消全选' : `全选当前 ${files.length} 个`}</button>`
            : ''
        }
      </div>

      ${
        !files.length
          ? `<div class="empty">当前筛选下没有改动文件。可切换顶部对比范围（如「最近 Commit」或「AI 会话文件」）。</div>`
          : `<div class="file-list">
              ${files
                .map((f) => {
                  const checked = state.selectedFiles.has(f.relPath);
                  const diffEntry = state.expandedDiffs.get(f.relPath);
                  const stClass = ['M', 'A', 'D', 'R'].includes(f.status) ? `st-${f.status}` : 'st-M';
                  return `
                    <div class="file-item ${checked ? 'checked' : ''}">
                      <div class="file-top">
                        <div class="file-left">
                          <input type="checkbox" data-check-file="${esc(f.relPath)}" ${checked ? 'checked' : ''} />
                          <span class="st-badge ${stClass}">${esc(f.status)}</span>
                          <span class="file-path" title="${esc(f.relPath)}">${esc(f.relPath)}</span>
                        </div>
                        <div class="file-right">
                          <span class="churn-num"><span class="add">+${f.additions}</span> <span class="del">-${f.deletions}</span></span>
                          <button class="btn btn-sm" data-diff="${esc(f.relPath)}">${diffEntry ? '收起 Diff' : '查看 Diff'}</button>
                          <button class="btn btn-sm" data-open-src="${esc(f.absPath)}" title="在右侧栏打开源码">📂 源码</button>
                        </div>
                      </div>
                      ${
                        f.touchedByAi || f.riskFlags?.length
                          ? `<div class="flag-row">
                              ${f.touchedByAi ? `<span class="flag flag-ai">AI 修改 ×${f.aiEditCount}</span>` : ''}
                              ${(f.riskFlags || [])
                                .map((fl) => `<span class="flag ${f.riskLevel === 'high' ? 'flag-high' : ''}">${esc(fl)}</span>`)
                                .join('')}
                            </div>`
                          : ''
                      }
                      ${
                        diffEntry === 'loading'
                          ? '<div class="diff-box">正在加载 Diff…</div>'
                          : diffEntry
                          ? `<div class="diff-box">${renderDiffLines(diffEntry.diff)}</div>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>`
      }
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  const data = state.data;
  if (!data) {
    root.innerHTML = '<div class="empty">正在扫描仓库改动与模块影响图…</div>';
    return;
  }

  const s = data.summary;
  const repos = data.repos || [];
  const repoOpts = repos.length
    ? repos
        .map(
          (r) =>
            `<option value="${esc(r.path)}" ${r.path === data.repoRoot ? 'selected' : ''}>${esc(r.name)} [${esc(r.branch)}]${r.dirtyCount ? ` · ${r.dirtyCount} 未提交` : ''}</option>`
        )
        .join('')
    : `<option value="">${esc(data.repoName)}</option>`;

  const scopes = [
    { id: 'working', label: '未提交' },
    { id: 'staged', label: '暂存区' },
    { id: 'last_commit', label: '最近 Commit' },
    { id: 'branch', label: '分支对比' },
    { id: 'session', label: 'AI 会话文件' },
  ];

  const overviewHtml = `
    <div class="card">
      <div class="card-head">
        <div class="card-title">🔥 模块改动热力图 <span class="card-sub">点击模块筛选对应文件 · 双击勾选该模块全部文件</span></div>
        <span class="card-sub">${data.commitSummary ? esc(data.commitSummary) : data.baseRef ? `对比基线: ${esc(data.baseRef)}` : ''}</span>
      </div>
      ${
        (data.modules || []).length
          ? `<div class="heat-grid">
              ${data.modules
                .map((m) => {
                  const sel = state.filterModule === m.id;
                  return `
                    <div class="heat-tile ${sel ? 'selected' : ''}" style="background:${heatBg(m.heat)}" data-mod-tile="${esc(m.id)}">
                      <div class="heat-name" title="${esc(m.label)}">${esc(m.label)}</div>
                      <div class="heat-meta">
                        <span>${m.fileCount} 文件${m.aiFileCount ? ` · AI×${m.aiFileCount}` : ''}</span>
                        <span><span class="add">+${m.additions}</span> <span class="del">-${m.deletions}</span></span>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>`
          : `<div class="empty">当前范围 (${esc(state.scope)}) 下无改动文件，试试切换「最近 Commit」或「AI 会话文件」。</div>`
      }
    </div>

    <div class="card">
      <div class="card-head">
        <div class="card-title">🕸 模块依赖与影响半径图 <span class="card-sub">点击节点聚焦对应模块</span></div>
        <span class="card-sub">${(data.graph?.nodes || []).length} 节点 · ${(data.graph?.edges || []).length} 关系</span>
      </div>
      ${renderImpactGraph(data.graph)}
    </div>
  `;

  root.innerHTML = `
    <div class="topbar">
      <select class="repo-select" id="repoSelect" title="选择要分析的本地 Git 仓库">${repoOpts}</select>
      <button class="btn" id="toggleAddRepoBtn">+ 仓库</button>
      <button class="btn" id="refreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? '…' : '↻ 刷新'}</button>
    </div>

    ${
      state.showAddRepo
        ? `<div class="add-repo-bar">
             <input id="customRepoInput" placeholder="输入本地 Git 仓库绝对路径，例如 /path/to/your/repo" />
             <button class="btn btn-primary" id="confirmAddRepoBtn">添加并扫描</button>
             <button class="btn" id="cancelAddRepoBtn">取消</button>
           </div>`
        : ''
    }

    <div class="topbar" style="justify-content:space-between">
      <div class="seg-group">
        ${scopes
          .map((sc) => `<button class="seg-btn ${state.scope === sc.id ? 'active' : ''}" data-scope="${sc.id}">${sc.label}</button>`)
          .join('')}
      </div>
      <div class="seg-group">
        <button class="seg-btn ${state.activeTab === 'overview' ? 'active' : ''}" data-tab="overview">🗺 全景 & 影响图</button>
        <button class="seg-btn ${state.activeTab === 'files' ? 'active' : ''}" data-tab="files">📁 文件 & Diff (${s.totalFiles})</button>
      </div>
    </div>

    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ''}

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">改动文件 / 模块</div>
        <div class="kpi-val">${s.totalFiles} <span style="font-size:12px;color:var(--text-muted)">/ ${s.totalModules} 模块</span></div>
      </div>
      <div class="kpi">
        <div class="kpi-label">代码行变更</div>
        <div class="kpi-val"><span class="add">+${s.totalAdditions}</span> <span class="del">-${s.totalDeletions}</span></div>
      </div>
      <div class="kpi">
        <div class="kpi-label">AI 亲手修改</div>
        <div class="kpi-val warn">${s.aiFilesCount} <span style="font-size:12px;color:var(--text-muted)">文件</span></div>
      </div>
      <div class="kpi">
        <div class="kpi-label">高风险关注</div>
        <div class="kpi-val ${s.highRiskCount > 0 ? 'del' : ''}">${s.highRiskCount} <span style="font-size:12px;color:var(--text-muted)">文件</span></div>
      </div>
    </div>

    ${renderReviewBar()}
    ${state.activeTab === 'overview' ? overviewHtml : ''}
    ${renderFilesSection(data)}
  `;

  bindEvents();
}

function bindEvents() {
  const repoSel = document.getElementById('repoSelect');
  if (repoSel) {
    repoSel.addEventListener('change', (e) => fetchChanges({ repoPath: e.target.value }));
  }

  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => fetchChanges());

  const toggleAddRepoBtn = document.getElementById('toggleAddRepoBtn');
  if (toggleAddRepoBtn) {
    toggleAddRepoBtn.addEventListener('click', () => {
      state.showAddRepo = !state.showAddRepo;
      render();
    });
  }

  const cancelAddRepoBtn = document.getElementById('cancelAddRepoBtn');
  if (cancelAddRepoBtn) {
    cancelAddRepoBtn.addEventListener('click', () => {
      state.showAddRepo = false;
      render();
    });
  }

  const confirmAddRepoBtn = document.getElementById('confirmAddRepoBtn');
  if (confirmAddRepoBtn) {
    confirmAddRepoBtn.addEventListener('click', async () => {
      const val = document.getElementById('customRepoInput')?.value?.trim();
      if (!val) return;
      try {
        const res = await app.callServerTool({ name: 'app_add_repo', arguments: { repo_path: val } });
        if (res?.isError) {
          showToast(res.structuredContent?.error || '无效路径');
        } else if (res?.structuredContent) {
          state.data = res.structuredContent;
          state.repoPath = state.data.repoRoot || val;
          state.showAddRepo = false;
          showToast(`已添加仓库 ${state.data.repoName}`);
        }
      } catch (err) {
        showToast(`添加失败: ${err?.message || err}`);
      }
      render();
    });
  }

  document.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => fetchChanges({ scope: btn.getAttribute('data-scope') }));
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.getAttribute('data-tab');
      render();
    });
  });

  document.querySelectorAll('[data-mod-tile]').forEach((el) => {
    el.addEventListener('click', () => {
      const mod = el.getAttribute('data-mod-tile');
      state.filterModule = state.filterModule === mod ? null : mod;
      render();
    });
    el.addEventListener('dblclick', () => {
      const mod = el.getAttribute('data-mod-tile');
      const m = (state.data?.modules || []).find((x) => x.id === mod);
      if (m) {
        for (const f of m.files || []) state.selectedFiles.add(f);
        showToast(`已勾选模块 ${mod} 的 ${m.files.length} 个文件`);
      }
    });
  });

  document.querySelectorAll('[data-mod-node]').forEach((el) => {
    el.addEventListener('click', () => {
      const mod = el.getAttribute('data-mod-node');
      if (!mod) return;
      state.filterModule = state.filterModule === mod ? null : mod;
      render();
    });
  });

  document.querySelectorAll('[data-fmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterMode = btn.getAttribute('data-fmode');
      render();
    });
  });

  const clearModBtn = document.getElementById('clearModFilterBtn');
  if (clearModBtn) {
    clearModBtn.addEventListener('click', () => {
      state.filterModule = null;
      render();
    });
  }

  const toggleSelectAllBtn = document.getElementById('toggleSelectAllBtn');
  if (toggleSelectAllBtn && state.data) {
    toggleSelectAllBtn.addEventListener('click', () => {
      const visible = getFilteredFiles(state.data);
      const allChecked = visible.every((f) => state.selectedFiles.has(f.relPath));
      if (allChecked) {
        for (const f of visible) state.selectedFiles.delete(f.relPath);
      } else {
        for (const f of visible) state.selectedFiles.add(f.relPath);
      }
      render();
    });
  }

  document.querySelectorAll('[data-check-file]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const rel = cb.getAttribute('data-check-file');
      if (cb.checked) state.selectedFiles.add(rel);
      else state.selectedFiles.delete(rel);
      render();
    });
  });

  document.querySelectorAll('[data-diff]').forEach((btn) => {
    btn.addEventListener('click', () => toggleFileDiff(btn.getAttribute('data-diff')));
  });

  document.querySelectorAll('[data-open-src]').forEach((btn) => {
    btn.addEventListener('click', () => openFileInAuxPane(btn.getAttribute('data-open-src')));
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-preset');
      const preset = REVIEW_PRESETS.find((p) => p.id === id);
      if (preset) {
        state.reviewPreset = id;
        state.reviewNote = preset.text;
        render();
      }
    });
  });

  const noteInput = document.getElementById('reviewNoteInput');
  if (noteInput) {
    noteInput.addEventListener('input', (e) => {
      state.reviewNote = e.target.value;
    });
  }

  const clearSelBtn = document.getElementById('clearSelBtn');
  if (clearSelBtn) {
    clearSelBtn.addEventListener('click', () => {
      state.selectedFiles.clear();
      render();
    });
  }

  const sendReviewBtn = document.getElementById('sendReviewBtn');
  if (sendReviewBtn) sendReviewBtn.addEventListener('click', () => dispatchReview('send'));

  const attachReviewBtn = document.getElementById('attachReviewBtn');
  if (attachReviewBtn) attachReviewBtn.addEventListener('click', () => dispatchReview('attach'));

  const copyReviewBtn = document.getElementById('copyReviewBtn');
  if (copyReviewBtn) copyReviewBtn.addEventListener('click', () => dispatchReview('copy'));
}

let hostDelivered = false;
let fallbackTimer = null;

app.ontoolinput = ({ arguments: args }) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  if (args?.scope) state.scope = args.scope;
  if (args?.repo_path) state.repoPath = args.repo_path;
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  state.loading = false;
  if (result?.structuredContent) {
    state.data = result.structuredContent;
    if (state.data.repoRoot) state.repoPath = state.data.repoRoot;
    if (state.data.scope) state.scope = state.data.scope;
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
        if (!state.data && !hostDelivered) fetchChanges();
      }, 450);
    }
  } catch (err) {
    showToast(`初始化失败: ${err?.message || err}`);
  }
}

init();
