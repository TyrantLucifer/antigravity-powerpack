import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const app = new App({ name: 'Skills & MCP Manager', version: '1.0.0' }, {});

const state = {
  data: null,
  tab: 'skills', // 'skills' | 'mcps' | 'plugins' | 'migrate'
  query: '',
  skillScope: 'all', // 'all' | 'global' | 'plugin' | 'builtin' | 'disabled'
  migrateOnlyNew: true,
  migrateSource: 'all', // 'all' | 'codex' | 'claude' | 'cursor'
  busyKey: '',
  loading: false,
  previews: new Map(), // filePath -> previewResult
  expandedTools: new Set(), // mcpId
  confirmDelete: '', // key awaiting 2nd click
  toast: null, // { text, isErr }
  toastTimer: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function showToast(text, isErr = false) {
  state.toast = { text, isErr };
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 4200);
  render();
}

function matchesQuery(textParts) {
  const q = state.query.trim().toLowerCase();
  if (!q) return true;
  const hay = textParts.filter(Boolean).join(' ').toLowerCase();
  return q.split(/\s+/).every((t) => hay.includes(t));
}

async function refreshInventory() {
  state.loading = true;
  render();
  try {
    const res = await app.callServerTool({ name: 'app_get_inventory', arguments: {} });
    if (res?.structuredContent?.ok) {
      state.data = res.structuredContent;
    }
  } catch (err) {
    showToast(`刷新失败: ${err?.message || err}`, true);
  } finally {
    state.loading = false;
    render();
  }
}

async function runAction(toolName, args, busyKey) {
  state.busyKey = busyKey;
  state.confirmDelete = '';
  render();
  try {
    const res = await app.callServerTool({ name: toolName, arguments: args });
    const sc = res?.structuredContent;
    if (sc?.inventory?.ok) {
      state.data = sc.inventory;
    }
    if (sc?.action) {
      showToast(sc.action.ok ? sc.action.message : sc.action.error, !sc.action.ok);
    } else if (sc?.error) {
      showToast(sc.error, true);
    }
  } catch (err) {
    showToast(`操作失败: ${err?.message || err}`, true);
  } finally {
    state.busyKey = '';
    render();
  }
}

async function togglePreview(filePath) {
  if (state.previews.has(filePath)) {
    state.previews.delete(filePath);
    render();
    return;
  }
  state.busyKey = `preview:${filePath}`;
  render();
  try {
    const res = await app.callServerTool({ name: 'app_read_preview', arguments: { file_path: filePath } });
    if (res?.structuredContent?.ok) {
      state.previews.set(filePath, res.structuredContent);
    } else {
      showToast(res?.structuredContent?.error || '无法预览该文件', true);
    }
  } catch (err) {
    showToast(`预览失败: ${err?.message || err}`, true);
  } finally {
    state.busyKey = '';
    render();
  }
}

async function openFile(filePath) {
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
      showToast(`全局视图不支持直接打开文件，可点「预览」查看：${filePath.split('/').pop()}`);
    }
  } catch {
    showToast(`文件路径：${filePath}`);
  }
}

function renderPreviewDrawer(filePath) {
  const pv = state.previews.get(filePath);
  if (!pv) return '';
  return `<div class="preview-box">${esc(pv.content)}</div>`;
}

function renderSkillsTab(data) {
  const scopes = [
    { id: 'all', label: `全部 (${data.summary.totalSkills})` },
    { id: 'global', label: `全局 (${data.summary.globalSkills})` },
    { id: 'plugin', label: `插件 (${data.summary.pluginSkills})` },
    { id: 'builtin', label: `内置 (${data.summary.builtinSkills})` },
    { id: 'disabled', label: `已停用 (${data.summary.disabledGlobalSkills})` },
  ];

  const list = (data.skills || []).filter((s) => {
    if (state.skillScope === 'disabled') {
      if (s.enabled) return false;
    } else if (state.skillScope !== 'all' && s.scope !== state.skillScope) {
      return false;
    }
    return matchesQuery([s.name, s.dirName, s.description, s.pluginName, s.scope]);
  });

  const cards = list
    .map((s) => {
      const pvOpen = state.previews.has(s.filePath);
      const isGlobal = s.scope === 'global';
      const delKey = `del-skill:${s.dirName}`;
      const isConfirmDel = state.confirmDelete === delKey;
      const scopeBadge =
        s.scope === 'global'
          ? '<span class="badge b-global">全局</span>'
          : s.scope === 'plugin'
          ? `<span class="badge b-plugin">插件: ${esc(s.pluginName)}</span>`
          : '<span class="badge b-builtin">系统内置</span>';
      const statusBadge = s.enabled
        ? '<span class="badge b-ok">已启用</span>'
        : '<span class="badge b-off">已停用</span>';

      return `
        <div class="card ${s.enabled ? '' : 'dimmed'}">
          <div class="card-head">
            <div class="card-title">
              <span>${esc(s.name)}</span>
              ${!s.hasFrontmatter ? '<span class="badge b-warn" title="缺少 YAML frontmatter">缺 frontmatter</span>' : ''}
            </div>
            <div class="badges">${scopeBadge}${statusBadge}</div>
          </div>
          <div class="desc">${esc(s.description || '（无描述）')}</div>
          <div class="meta-row">
            <span>列表 ~${s.promptTokens} tok</span>
            <span>·</span>
            <span>全文 ${fmtBytes(s.bytes)} (~${s.bodyTokens} tok)</span>
            ${s.hasScripts ? '<span>· 含 scripts/</span>' : ''}
            ${s.hasRefs ? '<span>· 含 references/</span>' : ''}
          </div>
          <div class="actions">
            <button class="btn btn-sm" data-preview="${esc(s.filePath)}">${pvOpen ? '收起预览' : '👁 预览 SKILL.md'}</button>
            <button class="btn btn-sm" data-open-file="${esc(s.filePath)}">📄 打开文件</button>
            ${
              isGlobal
                ? `
                  <button class="btn btn-sm ${s.enabled ? 'btn-warn' : 'btn-ok'}" data-toggle-skill="${esc(s.dirName)}" data-enable="${s.enabled ? '0' : '1'}" ${state.busyKey ? 'disabled' : ''}>
                    ${s.enabled ? '⏸ 停用' : '▶ 启用'}
                  </button>
                  <button class="btn btn-sm btn-danger" data-del-skill="${esc(s.dirName)}" ${state.busyKey ? 'disabled' : ''}>
                    ${isConfirmDel ? '确认删除？' : '🗑 删除'}
                  </button>
                `
                : ''
            }
          </div>
          ${renderPreviewDrawer(s.filePath)}
        </div>
      `;
    })
    .join('');

  return `
    <div class="pill-row">
      ${scopes
        .map((sc) => `<button class="pill ${state.skillScope === sc.id ? 'active' : ''}" data-skill-scope="${sc.id}">${sc.label}</button>`)
        .join('')}
    </div>
    ${cards || '<div class="empty">没有匹配的 Skill</div>'}
  `;
}

function renderMcpsTab(data) {
  const list = (data.mcps || []).filter((m) =>
    matchesQuery([m.name, m.originalName, m.pluginName, m.command, m.url, ...(m.tools || []).map((t) => t.name)])
  );

  const cards = list
    .map((m) => {
      const isGlobal = m.scope === 'global';
      const isReady = m.status === 'MCP_SERVER_STATUS_READY';
      const isErr = m.status.includes('ERROR') || m.status.includes('FAIL') || Boolean(m.error);
      const dotClass = isReady ? 'dot-ok' : isErr ? 'dot-err' : 'dot-off';
      const statusText = isReady ? 'READY' : m.disabled ? 'DISABLED' : m.status.replace('MCP_SERVER_STATUS_', '');
      const statusBadgeClass = isReady ? 'b-ok' : isErr ? 'b-err' : 'b-off';
      const toolsOpen = state.expandedTools.has(m.id);
      const delKey = `del-mcp:${m.originalName}`;
      const isConfirmDel = state.confirmDelete === delKey;

      const cmdDisplay =
        m.transport === 'http'
          ? `URL: ${m.url}`
          : `$ ${m.command}${m.args?.length ? ' ' + m.args.join(' ') : ''}`;

      const toolsHtml =
        toolsOpen && m.tools?.length
          ? `<div class="tools-list">${m.tools
              .map(
                (t) =>
                  `<div class="tool-item"><span class="tool-name">${esc(t.name)}</span>${t.description ? ` — <span class="desc">${esc(t.description)}</span>` : ''}</div>`
              )
              .join('')}</div>`
          : '';

      return `
        <div class="card ${m.disabled ? 'dimmed' : ''}">
          <div class="card-head">
            <div class="card-title">
              <span class="dot ${dotClass}"></span>
              <span>${esc(m.name)}</span>
            </div>
            <div class="badges">
              <span class="badge ${m.scope === 'global' ? 'b-global' : 'b-plugin'}">${m.scope === 'global' ? '全局' : `插件: ${esc(m.pluginName)}`}</span>
              <span class="badge b-builtin">${esc(m.transport)}</span>
              <span class="badge ${statusBadgeClass}">${esc(statusText)}</span>
            </div>
          </div>
          <div class="code-line" title="${esc(cmdDisplay)}">${esc(cmdDisplay)}</div>
          <div class="meta-row">
            <span>工具数: ${m.toolCount}</span>
            ${m.envKeys?.length ? `<span>· env keys: ${esc(m.envKeys.join(', '))}</span>` : ''}
            ${m.headerKeys?.length ? `<span>· headers: ${esc(m.headerKeys.join(', '))}</span>` : ''}
          </div>
          ${m.error ? `<div class="warn-box">错误: ${esc(m.error)}</div>` : ''}
          <div class="actions">
            ${
              m.tools?.length
                ? `<button class="btn btn-sm" data-toggle-tools="${esc(m.id)}">${toolsOpen ? '收起工具列表' : `🔧 查看 ${m.toolCount} 个工具`}</button>`
                : ''
            }
            <button class="btn btn-sm" data-refresh-mcp="${esc(m.name)}" ${state.busyKey ? 'disabled' : ''}>↻ 热重载</button>
            ${
              isGlobal
                ? `
                  <button class="btn btn-sm ${m.disabled ? 'btn-ok' : 'btn-warn'}" data-toggle-mcp="${esc(m.originalName)}" data-enable="${m.disabled ? '1' : '0'}" ${state.busyKey ? 'disabled' : ''}>
                    ${m.disabled ? '▶ 启用' : '⏸ 停用'}
                  </button>
                  <button class="btn btn-sm btn-danger" data-del-mcp="${esc(m.originalName)}" ${state.busyKey ? 'disabled' : ''}>
                    ${isConfirmDel ? '确认移除？' : '🗑 移除'}
                  </button>
                `
                : ''
            }
          </div>
          ${toolsHtml}
        </div>
      `;
    })
    .join('');

  return cards || '<div class="empty">当前没有匹配的 MCP 服务器（可在「Codex/Claude 导入」中按需引入）</div>';
}

function renderPluginsTab(data) {
  const plugins = (data.plugins || []).filter((p) =>
    matchesQuery([p.name, p.displayName, p.dir, p.description, ...(p.skillNames || []), ...(p.mcpNames || [])])
  );
  const rules = (data.rules || []).filter((r) => matchesQuery([r.name, r.trigger, r.globs, r.preview]));

  const pluginCards = plugins
    .map(
      (p) => `
      <div class="card ${p.disabled ? 'dimmed' : ''}">
        <div class="card-head">
          <div class="card-title">
            <span>${esc(p.displayName)}</span>
            <span class="meta-row">(${esc(p.dir)}${p.version ? ` v${esc(p.version)}` : ''})</span>
          </div>
          <div class="badges">
            <span class="badge ${p.isBuiltin ? 'b-builtin' : 'b-plugin'}">${p.isBuiltin ? '内置插件' : '本地插件'}</span>
            <span class="badge ${p.disabled ? 'b-off' : 'b-ok'}">${p.disabled ? '已停用' : '已启用'}</span>
          </div>
        </div>
        ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ''}
        <div class="chips">
          ${p.skillCount ? `<span class="chip">Skills: ${esc(p.skillNames.join(', '))}</span>` : ''}
          ${p.mcpCount ? `<span class="chip">MCP: ${esc(p.mcpNames.join(', '))}</span>` : ''}
          ${p.ruleCount ? `<span class="chip">Rules: ${p.ruleCount}</span>` : ''}
          ${p.agentCount ? `<span class="chip">Agents: ${p.agentCount}</span>` : ''}
          ${p.hasHooks ? `<span class="chip">Hooks</span>` : ''}
        </div>
        ${
          p.manifestPath
            ? `<div class="actions"><button class="btn btn-sm" data-open-file="${esc(p.manifestPath)}">📄 打开 plugin.json</button></div>`
            : ''
        }
      </div>
    `
    )
    .join('');

  const ruleCards = rules
    .map((r) => {
      const pvOpen = state.previews.has(r.filePath);
      const isMigratedMem = r.pluginName === 'migrated-memories';
      return `
        <div class="card">
          <div class="card-head">
            <div class="card-title">${esc(r.name)}</div>
            <div class="badges">
              <span class="badge ${r.scope === 'global' ? 'b-global' : 'b-plugin'}">${r.scope === 'global' ? '全局规则' : `插件: ${esc(r.pluginName)}`}</span>
              <span class="badge b-warn">${esc(r.trigger)}${r.globs ? `: ${esc(r.globs)}` : ''}</span>
            </div>
          </div>
          <div class="meta-row">
            <span>${fmtBytes(r.bytes)} (~${r.tokens} tok)</span>
            <span>·</span>
            <span>${esc(r.filePath)}</span>
          </div>
          <div class="actions">
            <button class="btn btn-sm" data-preview="${esc(r.filePath)}">${pvOpen ? '收起预览' : '👁 预览全文'}</button>
            <button class="btn btn-sm" data-open-file="${esc(r.filePath)}">📄 打开文件</button>
            ${
              isMigratedMem
                ? `<button class="btn btn-sm btn-danger" data-del-memory="${esc(r.filePath)}" ${state.busyKey ? 'disabled' : ''}>🗑 移除此条记忆</button>`
                : ''
            }
          </div>
          ${renderPreviewDrawer(r.filePath)}
        </div>
      `;
    })
    .join('');

  const hooksHtml = (data.hooks || []).length
    ? `
      <div class="section-head"><span>🪝 全局 Hooks（~/.gemini/config/hooks.json）</span></div>
      <div class="card">
        <div class="chips">
          ${data.hooks.map((h) => `<span class="chip">${esc(h.event)} (${h.count})</span>`).join('')}
        </div>
      </div>
    `
    : '';

  return `
    <div class="section-head"><span>📦 已安装插件 (${plugins.length})</span><span class="meta-row">插件整包开关请在 Antigravity 插件页切换</span></div>
    ${pluginCards || '<div class="empty">无匹配插件</div>'}
    <div class="section-head"><span>📜 生效中的 Rules 与记忆 (${rules.length})</span></div>
    ${ruleCards || '<div class="empty">无匹配规则</div>'}
    ${hooksHtml}
  `;
}

function renderMigrateTab(data) {
  const ext = data.external || { skills: [], mcps: [], memories: [] };
  const filterItem = (item, extraTexts = []) => {
    if (state.migrateOnlyNew && item.installed) return false;
    if (state.migrateSource !== 'all' && item.source !== state.migrateSource) return false;
    return matchesQuery([item.name, item.dirName, item.description, item.command, item.url, item.source, ...extraTexts]);
  };

  const mems = ext.memories.filter((m) => filterItem(m));
  const mcps = ext.mcps.filter((m) => filterItem(m));
  const skills = ext.skills.filter((s) => filterItem(s));

  const srcBadge = (src) => {
    if (src === 'codex') return '<span class="badge b-codex">Codex</span>';
    if (src === 'claude') return '<span class="badge b-claude">Claude</span>';
    return `<span class="badge b-cursor">${esc(src)}</span>`;
  };

  const memCards = mems
    .map((m) => {
      const pvOpen = state.previews.has(m.filePath);
      return `
        <div class="card">
          <div class="card-head">
            <div class="card-title">${esc(m.name)}</div>
            <div class="badges">
              ${srcBadge(m.source)}
              <span class="badge b-warn">${esc(m.trigger)}</span>
              ${m.installed ? '<span class="badge b-ok">✓ 已导入</span>' : '<span class="badge b-global">可导入</span>'}
            </div>
          </div>
          <div class="desc">${esc(m.description)}</div>
          <div class="meta-row"><span>${m.fileCount} 份文档 · ${fmtBytes(m.bytes)}</span></div>
          <div class="actions">
            <button class="btn btn-sm" data-preview="${esc(m.filePath)}">${pvOpen ? '收起预览' : '👁 预览'}</button>
            ${
              m.installed
                ? `<button class="btn btn-sm btn-danger" data-del-memory="${esc(m.targetPath)}" ${state.busyKey ? 'disabled' : ''}>↩ 撤回导入</button>`
                : `<button class="btn btn-sm btn-primary" data-import-memory="${esc(m.id)}" ${state.busyKey ? 'disabled' : ''}>⬇ 一键导入此项</button>`
            }
          </div>
          ${renderPreviewDrawer(m.filePath)}
        </div>
      `;
    })
    .join('');

  const mcpCards = mcps
    .map((m) => {
      const cmdDisplay = m.transport === 'http' ? `URL: ${m.url}` : `$ ${m.command}${m.args?.length ? ' ' + m.args.join(' ') : ''}`;
      return `
        <div class="card ${m.warning ? 'dimmed' : ''}">
          <div class="card-head">
            <div class="card-title">${esc(m.name)}</div>
            <div class="badges">
              ${srcBadge(m.source)}
              <span class="badge b-builtin">${esc(m.transport)}</span>
              ${m.installed ? '<span class="badge b-ok">✓ 已安装</span>' : m.warning ? '<span class="badge b-warn">不建议</span>' : '<span class="badge b-global">可导入</span>'}
            </div>
          </div>
          <div class="code-line">${esc(cmdDisplay)}</div>
          ${m.warning ? `<div class="warn-box">⚠️ ${esc(m.warning)}</div>` : ''}
          <div class="actions">
            ${
              m.installed
                ? '<span class="meta-row">已在 Antigravity MCP 列表中</span>'
                : `<button class="btn btn-sm ${m.warning ? 'btn-warn' : 'btn-primary'}" data-import-mcp="${esc(m.name)}" data-source="${esc(m.source)}" ${state.busyKey ? 'disabled' : ''}>${m.warning ? '强行导入' : '⬇ 一键导入到全局 MCP'}</button>`
            }
          </div>
        </div>
      `;
    })
    .join('');

  const skillCards = skills
    .map((s) => {
      const pvOpen = state.previews.has(s.filePath);
      return `
        <div class="card">
          <div class="card-head">
            <div class="card-title">${esc(s.dirName)}</div>
            <div class="badges">
              ${srcBadge(s.source)}
              ${s.installed ? '<span class="badge b-ok">✓ 已安装</span>' : '<span class="badge b-global">可导入</span>'}
            </div>
          </div>
          <div class="desc">${esc(s.description || '（无描述）')}</div>
          <div class="meta-row">
            <span>全文 ${fmtBytes(s.bytes)} (~${s.bodyTokens} tok)</span>
            ${s.hasScripts ? '<span>· 含 scripts/</span>' : ''}
            ${s.hasRefs ? '<span>· 含 references/</span>' : ''}
          </div>
          <div class="actions">
            <button class="btn btn-sm" data-preview="${esc(s.filePath)}">${pvOpen ? '收起预览' : '👁 预览 SKILL.md'}</button>
            ${
              s.installed
                ? '<span class="meta-row">已在 Antigravity 中</span>'
                : `<button class="btn btn-sm btn-primary" data-import-skill="${esc(s.dirName)}" data-source="${esc(s.source)}" ${state.busyKey ? 'disabled' : ''}>⬇ 仅导入这个 Skill</button>`
            }
          </div>
          ${renderPreviewDrawer(s.filePath)}
        </div>
      `;
    })
    .join('');

  return `
    <div class="pill-row">
      <button class="pill ${state.migrateOnlyNew ? 'active' : ''}" data-mig-only="1">仅看未导入</button>
      <button class="pill ${!state.migrateOnlyNew ? 'active' : ''}" data-mig-only="0">全部对比</button>
      <span style="width:6px"></span>
      ${['all', 'codex', 'claude', 'cursor']
        .map(
          (src) =>
            `<button class="pill ${state.migrateSource === src ? 'active' : ''}" data-mig-src="${src}">${src === 'all' ? '全部来源' : src.toUpperCase()}</button>`
        )
        .join('')}
    </div>

    <div class="section-head"><span>🧠 规则与长期记忆 (${mems.length})</span><span class="meta-row">不改源文件，按项导入到独立 migrated-memories 插件</span></div>
    ${memCards || '<div class="empty">没有待导入的规则或记忆</div>'}

    <div class="section-head"><span>🔌 MCP Servers (${mcps.length})</span><span class="meta-row">单项导入到全局 mcp_config.json 并热连接</span></div>
    ${mcpCards || '<div class="empty">没有待导入的 MCP 服务器</div>'}

    <div class="section-head"><span>🧩 Skills (${skills.length})</span><span class="meta-row">逐个挑选中意的 Skill，不整包污染</span></div>
    ${skillCards || '<div class="empty">没有待导入的 Skill</div>'}
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  const data = state.data;

  if (!data) {
    root.innerHTML = '<div class="empty">正在扫描 Antigravity Skills、MCP 与外部配置…</div>';
    return;
  }

  const s = data.summary;
  const totalImportable = s.importableSkills + s.importableMcps + s.importableMemories;

  let bodyHtml = '';
  if (state.tab === 'skills') bodyHtml = renderSkillsTab(data);
  else if (state.tab === 'mcps') bodyHtml = renderMcpsTab(data);
  else if (state.tab === 'plugins') bodyHtml = renderPluginsTab(data);
  else bodyHtml = renderMigrateTab(data);

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi ${state.tab === 'skills' ? 'active' : ''}" data-tab="skills">
        <div class="kpi-label"><span>🧩 Skills</span><span>${s.disabledGlobalSkills ? `${s.disabledGlobalSkills} 停用` : '全启用'}</span></div>
        <div class="kpi-val">${s.activeSkills} <span style="font-size:12px;color:var(--text-muted);font-weight:500">/ ${s.totalSkills}</span></div>
        <div class="kpi-sub">列表开销 ~${s.estimatedSkillHeaderTokens} tokens</div>
      </div>
      <div class="kpi ${state.tab === 'mcps' ? 'active' : ''}" data-tab="mcps">
        <div class="kpi-label"><span>🔌 MCP Servers</span><span>实时状态</span></div>
        <div class="kpi-val">${s.readyMcps} <span style="font-size:12px;color:var(--text-muted);font-weight:500">/ ${s.totalMcps}</span></div>
        <div class="kpi-sub">在线提供 ${s.totalMcpTools} 个工具</div>
      </div>
      <div class="kpi ${state.tab === 'plugins' ? 'active' : ''}" data-tab="plugins">
        <div class="kpi-label"><span>📦 Plugins & Rules</span></div>
        <div class="kpi-val">${s.totalPlugins} <span style="font-size:12px;color:var(--text-muted);font-weight:500">插件</span></div>
        <div class="kpi-sub">${s.totalRules} 条生效规则</div>
      </div>
      <div class="kpi ${state.tab === 'migrate' ? 'active' : ''}" data-tab="migrate">
        <div class="kpi-label"><span>🚚 Codex / Claude</span><span>可按项迁入</span></div>
        <div class="kpi-val">${totalImportable}</div>
        <div class="kpi-sub">${s.importableSkills} Skill · ${s.importableMcps} MCP · ${s.importableMemories} 记忆</div>
      </div>
    </div>

    <div class="tabs-bar">
      <div class="tab-row">
        <button class="tab-btn ${state.tab === 'skills' ? 'active' : ''}" data-tab="skills">🧩 Skills <span class="tab-count">${s.totalSkills}</span></button>
        <button class="tab-btn ${state.tab === 'mcps' ? 'active' : ''}" data-tab="mcps">🔌 MCP <span class="tab-count">${s.totalMcps}</span></button>
        <button class="tab-btn ${state.tab === 'plugins' ? 'active' : ''}" data-tab="plugins">📦 Plugins & Rules <span class="tab-count">${s.totalPlugins}</span></button>
        <button class="tab-btn ${state.tab === 'migrate' ? 'active' : ''}" data-tab="migrate">🚚 外部按项导入 <span class="tab-count">${totalImportable}</span></button>
      </div>
      <button class="btn btn-sm" id="refreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? '扫描中…' : '↻ 刷新'}</button>
    </div>

    <div class="toolbar">
      <input class="search-input" id="searchInput" type="search" placeholder="筛选名称、描述、命令、插件或工具名…" value="${esc(state.query)}" />
    </div>

    ${state.toast ? `<div class="toast ${state.toast.isErr ? 'err' : ''}">${esc(state.toast.text)}</div>` : ''}
    ${bodyHtml}
  `;

  bindEvents();
}

function bindEvents() {
  const input = document.getElementById('searchInput');
  if (input) {
    input.addEventListener('input', (e) => {
      state.query = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const next = document.getElementById('searchInput');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });
  }

  const refBtn = document.getElementById('refreshBtn');
  if (refBtn) refBtn.addEventListener('click', () => refreshInventory());

  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tab = el.getAttribute('data-tab');
      state.confirmDelete = '';
      render();
    });
  });

  document.querySelectorAll('[data-skill-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.skillScope = btn.getAttribute('data-skill-scope');
      render();
    });
  });

  document.querySelectorAll('[data-mig-only]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.migrateOnlyNew = btn.getAttribute('data-mig-only') === '1';
      render();
    });
  });

  document.querySelectorAll('[data-mig-src]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.migrateSource = btn.getAttribute('data-mig-src');
      render();
    });
  });

  document.querySelectorAll('[data-preview]').forEach((btn) => {
    btn.addEventListener('click', () => togglePreview(btn.getAttribute('data-preview')));
  });

  document.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => openFile(btn.getAttribute('data-open-file')));
  });

  document.querySelectorAll('[data-toggle-tools]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-toggle-tools');
      if (state.expandedTools.has(id)) state.expandedTools.delete(id);
      else state.expandedTools.add(id);
      render();
    });
  });

  document.querySelectorAll('[data-toggle-skill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.getAttribute('data-toggle-skill');
      const enable = btn.getAttribute('data-enable') === '1';
      runAction('app_toggle_skill', { dir_name: dir, enable }, `skill:${dir}`);
    });
  });

  document.querySelectorAll('[data-del-skill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.getAttribute('data-del-skill');
      const key = `del-skill:${dir}`;
      if (state.confirmDelete !== key) {
        state.confirmDelete = key;
        render();
        return;
      }
      runAction('app_delete_skill', { dir_name: dir }, key);
    });
  });

  document.querySelectorAll('[data-import-skill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.getAttribute('data-import-skill');
      const src = btn.getAttribute('data-source') || 'codex';
      runAction('app_import_skill', { dir_name: dir, source: src }, `imp-skill:${dir}`);
    });
  });

  document.querySelectorAll('[data-toggle-mcp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-toggle-mcp');
      const enable = btn.getAttribute('data-enable') === '1';
      runAction('app_toggle_mcp', { server_name: name, enable }, `mcp:${name}`);
    });
  });

  document.querySelectorAll('[data-del-mcp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-del-mcp');
      const key = `del-mcp:${name}`;
      if (state.confirmDelete !== key) {
        state.confirmDelete = key;
        render();
        return;
      }
      runAction('app_delete_mcp', { server_name: name }, key);
    });
  });

  document.querySelectorAll('[data-import-mcp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-import-mcp');
      const src = btn.getAttribute('data-source') || 'codex';
      runAction('app_import_mcp', { server_name: name, source: src }, `imp-mcp:${name}`);
    });
  });

  document.querySelectorAll('[data-refresh-mcp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-refresh-mcp');
      runAction('app_refresh_mcp', { server_name: name }, `ref-mcp:${name}`);
    });
  });

  document.querySelectorAll('[data-import-memory]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-import-memory');
      runAction('app_import_memory', { memory_id: id }, `imp-mem:${id}`);
    });
  });

  document.querySelectorAll('[data-del-memory]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fp = btn.getAttribute('data-del-memory');
      runAction('app_delete_memory', { file_path: fp }, `del-mem:${fp}`);
    });
  });
}

let hostDelivered = false;
let fallbackTimer = null;

app.ontoolinput = ({ arguments: args }) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  if (args?.tab) state.tab = args.tab;
  if (typeof args?.query === 'string') state.query = args.query;
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  hostDelivered = true;
  if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
  state.loading = false;
  if (result?.structuredContent?.ok) {
    state.data = result.structuredContent;
    if (result.structuredContent.initialTab) state.tab = result.structuredContent.initialTab;
    if (typeof result.structuredContent.initialQuery === 'string') state.query = result.structuredContent.initialQuery;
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
        if (!state.data && !hostDelivered) refreshInventory();
      }, 450);
    }
  } catch (err) {
    showToast(`初始化失败: ${err?.message || err}`, true);
  }
}

init();
