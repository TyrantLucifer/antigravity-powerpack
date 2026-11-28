import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Notify Bridge', version: '1.0.0' }, {});

const state = {
  data: null,
  saving: false,
  testing: false,
  showExtraChannels: false,
  toast: null, // { text, isErr }
  toastTimer: null,
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(text, isErr = false) {
  state.toast = { text, isErr };
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { state.toast = null; render(); }, 4500);
  render();
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 19);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function fetchState() {
  const res = await app.callServerTool({ name: 'app_get_state', arguments: {} });
  if (res?.structuredContent?.ok) {
    state.data = res.structuredContent;
    render();
  }
}

function collectFormConfig() {
  const cur = state.data?.config || {};
  return {
    enabled: document.getElementById('cfgEnabled')?.checked ?? cur.enabled,
    rules: {
      minDurationSec: Math.max(0, Number(document.getElementById('rMinDur')?.value ?? 20)),
      onlyWhenAwayOrScreenOff: document.getElementById('rOnlyAway')?.checked ?? false,
      idleThresholdSec: Math.max(10, Number(document.getElementById('rIdleSec')?.value ?? 60)),
      alwaysNotifyOnError: document.getElementById('rOnErr')?.checked ?? true,
      ignoreUserCanceled: document.getElementById('rIgnoreCancel')?.checked ?? true,
      maxReplyChars: Math.max(300, Math.min(4000, Number(document.getElementById('rMaxChars')?.value ?? 2400))),
      includeUserPrompt: document.getElementById('rIncludePrompt')?.checked ?? true,
    },
    channels: {
      feishu: {
        enabled: document.getElementById('cFeishuOn')?.checked ?? true,
        webhookUrl: document.getElementById('cFeishuUrl')?.value?.trim() || '',
        secret: document.getElementById('cFeishuSecret')?.value?.trim() || '',
        atAll: document.getElementById('cFeishuAtAll')?.checked ?? false,
      },
      bark: {
        enabled: document.getElementById('cBarkOn')?.checked ?? (cur.channels?.bark?.enabled || false),
        endpoint: document.getElementById('cBarkUrl')?.value?.trim() ?? (cur.channels?.bark?.endpoint || ''),
        group: document.getElementById('cBarkGroup')?.value?.trim() || cur.channels?.bark?.group || 'Antigravity',
      },
      webhook: {
        enabled: document.getElementById('cWhOn')?.checked ?? (cur.channels?.webhook?.enabled || false),
        url: document.getElementById('cWhUrl')?.value?.trim() ?? (cur.channels?.webhook?.url || ''),
        format: document.getElementById('cWhFmt')?.value || cur.channels?.webhook?.format || 'json',
      },
    },
  };
}

async function saveConfig() {
  if (state.saving) return;
  state.saving = true;
  render();
  try {
    const config = collectFormConfig();
    const res = await app.callServerTool({ name: 'app_save_config', arguments: { config } });
    if (res?.structuredContent?.ok) {
      state.data = res.structuredContent;
      showToast('配置已保存到本地（0600 私有权限），下次任务结束即自动生效！');
    }
  } catch (err) {
    showToast(`保存失败: ${err?.message || err}`, true);
  } finally {
    state.saving = false;
    render();
  }
}

async function sendTest() {
  if (state.testing) return;
  // Save current form first so user doesn't have to click Save + Test separately
  const config = collectFormConfig();
  state.testing = true;
  render();
  try {
    await app.callServerTool({ name: 'app_save_config', arguments: { config } });
    const res = await app.callServerTool({ name: 'app_send_test', arguments: {} });
    if (res?.structuredContent?.ok) {
      state.data = res.structuredContent;
      const tr = res.structuredContent.testResult;
      if (tr?.ok) showToast('🎉 测试卡片已成功发送到你的手机飞书！');
      else showToast(`推送失败：${tr?.error || '请检查 Webhook 地址或签名密钥'}`, true);
    }
  } catch (err) {
    showToast(`测试失败: ${err?.message || err}`, true);
  } finally {
    state.testing = false;
    render();
  }
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  const d = state.data;
  if (!d) {
    root.innerHTML = '<div class="empty">正在加载 Notify Bridge…</div>';
    return;
  }

  const cfg = d.config;
  const r = cfg.rules;
  const fsCfg = cfg.channels.feishu;
  const barkCfg = cfg.channels.bark;
  const whCfg = cfg.channels.webhook;
  const hasChannel = (d.configuredChannels || []).length > 0;

  root.innerHTML = `
    <div class="topbar">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <strong style="font-size:15px">🔔 Notify Bridge</strong>
        <span class="pill ${cfg.enabled && hasChannel ? 'pill-ok' : 'pill-off'}">
          ${cfg.enabled && hasChannel ? `● 运行中 (${d.configuredChannels.join(', ')})` : cfg.enabled ? '未配置渠道' : '已暂停'}
        </span>
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn btn-test" data-act="test" ${state.testing ? 'disabled' : ''}>${state.testing ? '发送中…' : '📲 保存并发送测试卡片'}</button>
        <button class="btn btn-primary" data-act="save" ${state.saving ? 'disabled' : ''}>${state.saving ? '保存中…' : '💾 保存配置'}</button>
      </div>
    </div>

    ${state.toast ? `<div class="toast ${state.toast.isErr ? 'err' : ''}">${esc(state.toast.text)}</div>` : ''}

    <div class="card feishu-accent">
      <div class="topbar">
        <strong>🪶 飞书 / Lark 自定义机器人（推荐主力渠道）</strong>
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer">
          <input type="checkbox" id="cFeishuOn" ${fsCfg.enabled ? 'checked' : ''} /> 启用飞书推送
        </label>
      </div>
      <div class="field">
        <label>Webhook URL（支持飞书 open.feishu.cn 与 Lark open.larksuite.com）</label>
        <input id="cFeishuUrl" type="url" value="${esc(fsCfg.webhookUrl)}" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
      </div>
      <div class="grid-2">
        <div class="field">
          <label>签名校验密钥 Secret（可选，开启安全校验时填写）</label>
          <input id="cFeishuSecret" type="password" value="${esc(fsCfg.secret)}" placeholder="留空表示未开启签名校验" />
        </div>
        <div class="switch-row" style="align-self:end">
          <label for="cFeishuAtAll"><strong>卡片内 @所有人</strong><small>紧急强提醒时开启</small></label>
          <input type="checkbox" id="cFeishuAtAll" ${fsCfg.atAll ? 'checked' : ''} />
        </div>
      </div>
      <div class="tip-box">
        <b>30 秒接入步骤：</b>在飞书建一个仅含自己的单人群（或项目群）→ 群设置 → 群机器人 → 添加「自定义机器人」→ 复制 Webhook 粘贴到上方 → 点右上角「📲 保存并发送测试卡片」。<br/>
        <b>息屏防断线提示：</b>建议同时在 Antigravity <b>Settings → App Settings</b> 开启 <b>Keep computer awake</b>，息屏/锁屏期间任务照常执行，跑完秒推手机！
      </div>
    </div>

    <div class="card">
      <div class="topbar">
        <strong>⚙️ 触发与防打扰规则（Stop Hook &lt; 5ms 非阻塞）</strong>
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer">
          <input type="checkbox" id="cfgEnabled" ${cfg.enabled ? 'checked' : ''} /> 总开关
        </label>
      </div>

      <div class="grid-2">
        <div class="field">
          <label>最小任务耗时阈值（秒，设为 0 则每轮都推）</label>
          <input id="rMinDur" type="number" min="0" step="5" value="${r.minDurationSec}" />
        </div>
        <div class="field">
          <label>判定「离开电脑」空闲时长（秒，仅息屏模式生效）</label>
          <input id="rIdleSec" type="number" min="10" step="10" value="${r.idleThresholdSec}" />
        </div>
        <div class="field">
          <label>单卡片最大回复字数（防超出飞书限制）</label>
          <input id="rMaxChars" type="number" min="300" max="4000" step="200" value="${r.maxReplyChars}" />
        </div>
      </div>

      <div class="switch-row">
        <label for="rOnlyAway">
          <strong>🌙 仅息屏 / 离开电脑时推送（macOS 智能感知）</strong>
          <small>人在屏幕前干活不打扰；一旦息屏或空闲 ≥ 阈值立刻推送手机（当前状态：${d.screen?.displayAsleep ? '息屏中' : `亮屏 · 空闲 ${d.screen?.idleSec ?? 0}s`}）</small>
        </label>
        <input type="checkbox" id="rOnlyAway" ${r.onlyWhenAwayOrScreenOff ? 'checked' : ''} />
      </div>

      <div class="grid-2">
        <div class="switch-row">
          <label for="rOnErr"><strong>❌ 报错时无视阈值立即告警</strong><small>任务异常中止立刻通知手机</small></label>
          <input type="checkbox" id="rOnErr" ${r.alwaysNotifyOnError ? 'checked' : ''} />
        </div>
        <div class="switch-row">
          <label for="rIgnoreCancel"><strong>跳过用户手动取消的任务</strong><small>点 Cancel 不发通知</small></label>
          <input type="checkbox" id="rIgnoreCancel" ${r.ignoreUserCanceled ? 'checked' : ''} />
        </div>
      </div>
      <div class="switch-row">
        <label for="rIncludePrompt"><strong>卡片内附带原指令摘要</strong><small>同时跑多个任务时方便一眼区分是哪个任务完成了</small></label>
        <input type="checkbox" id="rIncludePrompt" ${r.includeUserPrompt ? 'checked' : ''} />
      </div>
    </div>

    <div class="card">
      <div class="topbar">
        <strong>🌐 更多推送渠道（Bark iOS / 钉钉 / Slack / 自定义 Webhook）</strong>
        <button class="btn btn-sm" data-act="toggle-extra">${state.showExtraChannels ? '收起 ▴' : '展开配置 ▾'}</button>
      </div>
      ${state.showExtraChannels ? `
        <div class="grid-2">
          <div class="field">
            <label>Bark Endpoint（iOS 极速推送）</label>
            <input id="cBarkUrl" value="${esc(barkCfg.endpoint)}" placeholder="https://api.day.app/your_key" />
          </div>
          <div class="switch-row" style="align-self:end">
            <label for="cBarkOn"><strong>启用 Bark</strong><small>分组: ${esc(barkCfg.group)}</small></label>
            <input type="checkbox" id="cBarkOn" ${barkCfg.enabled ? 'checked' : ''} />
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>通用 Webhook URL（钉钉 / Slack / ntfy）</label>
            <input id="cWhUrl" value="${esc(whCfg.url)}" placeholder="https://..." />
          </div>
          <div class="field">
            <label>Payload 格式</label>
            <select id="cWhFmt">
              <option value="json" ${whCfg.format === 'json' ? 'selected' : ''}>标准 JSON</option>
              <option value="dingtalk" ${whCfg.format === 'dingtalk' ? 'selected' : ''}>钉钉 Markdown</option>
              <option value="slack" ${whCfg.format === 'slack' ? 'selected' : ''}>Slack Incoming</option>
            </select>
          </div>
        </div>
        <div class="switch-row">
          <label for="cWhOn"><strong>启用通用 Webhook</strong><small>可与飞书同时并发推送</small></label>
          <input type="checkbox" id="cWhOn" ${whCfg.enabled ? 'checked' : ''} />
        </div>
      ` : ''}
    </div>

    <div class="card">
      <div class="topbar">
        <strong>📜 最近触发与推送日志 (${(d.history || []).length})</strong>
        <div style="display:flex;gap:5px">
          <button class="btn btn-sm" data-act="refresh">↻ 刷新</button>
          <button class="btn btn-sm" data-act="clear-log">清空日志</button>
        </div>
      </div>
      <div class="log-list">
        ${(d.history || []).length ? d.history.map((h) => {
          const cls = h.outcome === 'sent' ? 'pill-ok' : h.outcome === 'failed' ? 'pill-err' : 'pill-skip';
          const lbl = h.outcome === 'sent' ? '已推送' : h.outcome === 'failed' ? '失败' : '已跳过';
          const chInfo = (h.channels || []).map((c) => `${c.channel}:${c.ok ? '✓' : c.error}`).join(' · ');
          return `
            <div class="log-item">
              <div class="log-head">
                <div style="display:flex;align-items:center;gap:6px;min-width:0">
                  <span class="pill ${cls}">${lbl}</span>
                  <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(h.title || '通知事件')}</strong>
                </div>
                <span class="log-meta">${esc(fmtTime(h.at))}${h.durationSec != null ? ` · ${h.durationSec}s` : ''}</span>
              </div>
              <div class="log-meta">${esc(h.reason || chInfo || h.source)}</div>
            </div>
          `;
        }).join('') : '<div class="empty">暂无推送记录，配置飞书 Webhook 后点「📲 保存并发送测试卡片」试一试！</div>'}
      </div>
    </div>
  `;
}

document.getElementById('root').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.getAttribute('data-act');
  if (act === 'save') await saveConfig();
  else if (act === 'test') await sendTest();
  else if (act === 'refresh') await fetchState();
  else if (act === 'toggle-extra') { state.showExtraChannels = !state.showExtraChannels; render(); }
  else if (act === 'clear-log') {
    const res = await app.callServerTool({ name: 'app_clear_history', arguments: {} });
    if (res?.structuredContent?.ok) { state.data = res.structuredContent; render(); }
  }
});

app.ontoolresult = (res) => {
  if (res?.structuredContent?.ok) {
    state.data = res.structuredContent;
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state.data) await fetchState();
}

init();
