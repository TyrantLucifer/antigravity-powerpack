import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Agent Pet', version: '1.0.0' }, {});

// Compact 12x12 pixel art sprite sheets (2 frames each)
const SPRITES = {
  egg: [
    [
      '....4444....',
      '...411114...',
      '..41122114..',
      '..41211214..',
      '.4111111114.',
      '.4113113114.',
      '.4111111114.',
      '..41122114..',
      '..41111114..',
      '...444444...',
    ],
    [
      '.....4444...',
      '....411114..',
      '...41122114.',
      '...41211214.',
      '..4111111114',
      '..4113113114',
      '..4111111114',
      '...41122114.',
      '...41111114.',
      '....444444..',
    ],
  ],
  neko: [
    [
      '.11......11.',
      '.121....121.',
      '.1111111111.',
      '.1111111111.',
      '.1131111311.',
      '.1211441121.',
      '..11111111..',
      '..11122111.1',
      '..111221111.',
      '...11..11...',
    ],
    [
      '.11......11.',
      '.121....121.',
      '.1111111111.',
      '.1111111111.',
      '.1133113311.',
      '.1211441121.',
      '..11111111.1',
      '..111221111.',
      '..11122111..',
      '..11....11..',
    ],
  ],
  bot: [
    [
      '.....22.....',
      '.....11.....',
      '..11111111..',
      '.1133333311.',
      '.1132332311.',
      '.1133333311.',
      '..11111111..',
      '.4112222114.',
      '..11111111..',
      '...11..11...',
    ],
    [
      '.....33.....',
      '.....11.....',
      '..11111111..',
      '.1133333311.',
      '.1134334311.',
      '.1133333311.',
      '..11111111..',
      '..11222211..',
      '.4111111114.',
      '..11....11..',
    ],
  ],
  fox: [
    [
      '.11......11.',
      '.131....131.',
      '.1111111111.',
      '.1141111411.',
      '.2211331122.',
      '..22222222..',
      '..11222211.2',
      '..1122221112',
      '..111111111.',
      '...11..11...',
    ],
    [
      '.11......11.',
      '.131....131.',
      '.1111111111.',
      '.1141111411.',
      '.2211331122.',
      '..22222222.2',
      '..1122221112',
      '..112222111.',
      '..11111111..',
      '..11....11..',
    ],
  ],
};

const PALETTES = {
  egg: { '1': '#f8fafc', '2': '#38bdf8', '3': '#f472b6', '4': '#94a3b8' },
  neko: { '1': '#f472b6', '2': '#fbcfe8', '3': '#0f172a', '4': '#fb7185' },
  bot: { '1': '#38bdf8', '2': '#fbbf24', '3': '#0f172a', '4': '#34d399' },
  fox: { '1': '#f97316', '2': '#ffedd5', '3': '#0f172a', '4': '#10b981' },
};

const THEMES = {
  cyber: { skyTop: '#0b1026', skyBot: '#1d1440', ground: '#1e1b4b', grid: '#312e81', star: '#38bdf8' },
  forest: { skyTop: '#071b16', skyBot: '#0f2f24', ground: '#134e4a', grid: '#115e59', star: '#6ee7b7' },
  midnight: { skyTop: '#050814', skyBot: '#0f172a', ground: '#1e293b', grid: '#334155', star: '#fbbf24' },
};

const QUOTES = [
  '缓存命中拉满，心情大好！',
  'Bug 退散！单测全绿！',
  '喝口水，起来伸个懒腰吧~',
  '今天的代码架构优雅极了！',
  '我在旁边帮你盯着 Agent 呢~',
  '多用 /compact，上下文轻如燕！',
];

const state = {
  snap: null,
  speech: '欢迎回来！点我可以互动~',
  speechTimer: null,
  particles: [],
  pomo: { running: false, mode: 'focus', secsLeft: 25 * 60, timerId: null },
  pollTimer: null,
  rafId: null,
  lastFrameMs: 0,
  tick: 0,
  shellBuilt: false,
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtTok(n) {
  const v = Number(n || 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(v);
}

function say(text) {
  state.speech = text;
  const el = document.getElementById('petSpeech');
  if (el) el.textContent = text;
  clearTimeout(state.speechTimer);
  state.speechTimer = setTimeout(() => {
    const def = state.snap?.rpg?.isAgentWorking
      ? '⌨️ Agent 正在全力敲代码！'
      : state.snap?.rpg?.cacheBuff
      ? '⚡ 缓存暴击 Buff 激活中！'
      : '🐾 随时陪你写代码~';
    state.speech = def;
    const node = document.getElementById('petSpeech');
    if (node) node.textContent = def;
  }, 3500);
}

function spawnParticles(color, count = 8) {
  for (let i = 0; i < count; i++) {
    state.particles.push({
      x: 68 + Math.random() * 24,
      y: 36 + Math.random() * 14,
      vx: (Math.random() - 0.5) * 1.8,
      vy: -0.9 - Math.random() * 1.4,
      life: 14 + Math.floor(Math.random() * 10),
      color,
    });
  }
}

// 10 FPS battery-friendly discrete pixel renderer (<0.15ms/frame, auto-pauses when hidden)
function drawFrame(now) {
  state.rafId = requestAnimationFrame(drawFrame);
  if (document.hidden) return;
  if (now - state.lastFrameMs < 110) return;
  state.lastFrameMs = now;
  state.tick++;

  const canvas = document.getElementById('petCanvas');
  if (!canvas || !state.snap) return;
  const ctx = canvas.getContext('2d');
  const W = 160;
  const H = 90;
  if (canvas.width !== W) { canvas.width = W; canvas.height = H; }

  const { profile, rpg } = state.snap;
  const th = THEMES[profile.theme] || THEMES.cyber;

  // Sky gradient (banded retro style)
  ctx.fillStyle = th.skyTop;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = th.skyBot;
  ctx.fillRect(0, 26, W, 38);

  // Twinkling pixel stars
  for (let i = 0; i < 12; i++) {
    const sx = (i * 29 + 11) % (W - 6);
    const sy = (i * 17 + 7) % 44;
    if ((state.tick + i) % 5 !== 0) {
      ctx.fillStyle = i % 3 === 0 ? th.star : '#cbd5e1';
      ctx.fillRect(sx, sy, 2, 2);
    }
  }

  // Retro ground grid
  ctx.fillStyle = th.ground;
  ctx.fillRect(0, 64, W, 26);
  ctx.fillStyle = th.grid;
  ctx.fillRect(0, 64, W, 2);
  for (let gx = 0; gx < W; gx += 16) {
    ctx.fillRect(gx, 66, 1, 24);
  }

  // Optional pixel laptop when Agent is actively working!
  if (rpg.isAgentWorking) {
    ctx.fillStyle = '#334155';
    ctx.fillRect(102, 54, 24, 14);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(104, 56, 20, 10);
    // Scrolling green code lines
    ctx.fillStyle = '#34d399';
    const offset = state.tick % 4;
    ctx.fillRect(106, 58 + (offset % 2), 10, 1);
    ctx.fillRect(106, 61, 14, 1);
    ctx.fillRect(106, 63, 8, 1);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(98, 68, 32, 3);
    // Flying code bits
    if (state.tick % 3 === 0) spawnParticles('#34d399', 1);
  } else if (rpg.isNight) {
    // Cozy pixel coffee mug
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(114, 60, 8, 8);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(115, 61, 6, 2);
    ctx.fillStyle = 'rgba(248,250,252,0.5)';
    ctx.fillRect(116 + (state.tick % 2), 56, 1, 3);
  }

  // Pet sprite + bounce
  const spriteKey = rpg.stage.id === 0 ? 'egg' : (SPRITES[profile.species] ? profile.species : 'neko');
  const frames = SPRITES[spriteKey];
  const frame = frames[Math.floor(state.tick / 3) % frames.length];
  const pal = PALETTES[spriteKey];
  const px = 3;
  const bob = rpg.isAgentWorking ? (state.tick % 2 === 0 ? -2 : 0) : (Math.floor(state.tick / 4) % 2 === 0 ? -1 : 0);
  const baseX = rpg.isAgentWorking ? 62 : 62;
  const baseY = 36 + bob;

  // Ground shadow
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(baseX + 4, 67, 28, 4);

  // Evolution Crown for Lv.15+ or Cyber Halo for Lv.8+
  if (rpg.stage.id >= 3) {
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(baseX + 10, baseY - 6, 16, 4);
    ctx.fillRect(baseX + 10, baseY - 9, 3, 3);
    ctx.fillRect(baseX + 16, baseY - 10, 4, 4);
    ctx.fillRect(baseX + 23, baseY - 9, 3, 3);
  } else if (rpg.stage.id >= 2) {
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(baseX + 10, baseY - 5, 16, 2);
  }

  // Draw pixel sprite
  for (let r = 0; r < frame.length; r++) {
    const row = frame[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch === '.' || !pal[ch]) continue;
      ctx.fillStyle = pal[ch];
      ctx.fillRect(baseX + c * px, baseY + r * px, px, px);
    }
  }

  // Golden Cache Buff sparkles
  if (rpg.cacheBuff && state.tick % 5 === 0) {
    spawnParticles('#fbbf24', 1);
  }

  // Update & draw particles
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.life--;
    if (p.life <= 0) {
      state.particles.splice(i, 1);
      continue;
    }
    ctx.fillStyle = p.color;
    ctx.fillRect(Math.round(p.x), Math.round(p.y), 2, 2);
  }
}

function fmtClock(secs) {
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function updatePomoClockOnly() {
  const el = document.getElementById('pomoClock');
  if (el) el.textContent = fmtClock(state.pomo.secsLeft);
}

function togglePomodoro() {
  if (state.pomo.running) {
    clearInterval(state.pomo.timerId);
    state.pomo.running = false;
    state.pomo.timerId = null;
    renderStatsShell();
    return;
  }
  state.pomo.running = true;
  state.pomo.timerId = setInterval(async () => {
    state.pomo.secsLeft--;
    if (state.pomo.secsLeft <= 0) {
      clearInterval(state.pomo.timerId);
      state.pomo.running = false;
      state.pomo.timerId = null;
      if (state.pomo.mode === 'focus') {
        state.pomo.mode = 'break';
        state.pomo.secsLeft = 5 * 60;
        spawnParticles('#fbbf24', 16);
        say('🍅 番茄钟完成！+80 XP，休息 5 分钟~');
        const res = await app.callServerTool({ name: 'app_interact_pet', arguments: { action: 'pomodoro_done' } });
        if (res?.structuredContent?.ok) { state.snap = res.structuredContent; renderStatsShell(); }
      } else {
        state.pomo.mode = 'focus';
        state.pomo.secsLeft = 25 * 60;
        say('☕ 休息结束，开始下一轮心流专注！');
        renderStatsShell();
      }
      return;
    }
    updatePomoClockOnly();
  }, 1000);
  renderStatsShell();
}

async function refreshSnapshot() {
  if (document.hidden) return;
  const res = await app.callServerTool({ name: 'app_get_pet', arguments: {} });
  if (res?.structuredContent?.ok) {
    state.snap = res.structuredContent;
    renderStatsShell();
  }
}

function renderStatsShell() {
  const root = document.getElementById('root');
  if (!root || !state.snap) return;
  const { profile, rpg, telemetry, achievements, scanMs } = state.snap;

  if (!state.shellBuilt) {
    root.innerHTML = `
      <div class="card">
        <div class="topbar">
          <div>
            <strong id="petNameDisplay" style="font-size:15px"></strong>
            <span id="petStageDisplay" style="margin-left:6px;font-size:11.5px;color:var(--muted)"></span>
          </div>
          <span class="lv-badge" id="petLvDisplay"></span>
        </div>
        <div class="stage-box">
          <canvas id="petCanvas" title="点击摸头互动！"></canvas>
          <div class="speech" id="petSpeech">${esc(state.speech)}</div>
          <div class="status-pill" id="petStatusPill"></div>
        </div>
        <div>
          <div class="lv-head">
            <span style="font-size:11px;color:var(--muted)">经验值 XP</span>
            <span id="xpText" style="font-family:var(--mono);font-size:11px;color:var(--muted)"></span>
          </div>
          <div class="xp-track"><div class="xp-fill" id="xpFill"></div></div>
        </div>
        <div class="btn-row">
          <button class="btn btn-pink" data-act="feed">🍖 投喂 (+15 XP)</button>
          <button class="btn" data-act="pat">💖 摸头互动</button>
          <button class="btn btn-sm" data-act="species" data-val="neko">🐱 猫</button>
          <button class="btn btn-sm" data-act="species" data-val="bot">🤖 机甲</button>
          <button class="btn btn-sm" data-act="species" data-val="fox">🦊 灵狐</button>
          <button class="btn btn-sm" data-act="theme">🎨 场景</button>
        </div>
      </div>

      <div class="card">
        <div class="topbar">
          <strong>📊 实时养成数据</strong>
          <span id="scanMsDisplay" style="font-family:var(--mono);font-size:10.5px;color:var(--dim)"></span>
        </div>
        <div class="stats-grid" id="statsGrid"></div>
      </div>

      <div class="card">
        <div class="pomo-row">
          <div>
            <strong id="pomoTitle">🍅 番茄专注钟</strong>
            <div style="font-size:11px;color:var(--muted)" id="pomoSub"></div>
          </div>
          <div class="pomo-clock" id="pomoClock">25:00</div>
          <div class="btn-row">
            <button class="btn btn-sm btn-pink" id="pomoToggleBtn" data-act="pomo-toggle">开始</button>
            <button class="btn btn-sm" data-act="pomo-reset">重置</button>
          </div>
        </div>
      </div>

      <div class="card">
        <strong>🏆 极客成就墙</strong>
        <div class="ach-grid" id="achGrid"></div>
      </div>
    `;
    state.shellBuilt = true;
    if (!state.rafId) state.rafId = requestAnimationFrame(drawFrame);
  }

  // Targeted DOM patches (canvas stays untouched & silky smooth!)
  document.getElementById('petNameDisplay').textContent = profile.name;
  document.getElementById('petStageDisplay').textContent = `· ${rpg.stage.title} · 心情 ${rpg.moodScore}%`;
  document.getElementById('petLvDisplay').textContent = `Lv.${rpg.level}`;
  document.getElementById('xpText').textContent = `${rpg.totalXp} / ${rpg.xpForNext} XP (${rpg.levelProgressPct}%)`;
  document.getElementById('xpFill').style.width = `${rpg.levelProgressPct}%`;
  document.getElementById('scanMsDisplay').textContent = `零Hook · 扫描 ${scanMs}ms`;

  const pill = document.getElementById('petStatusPill');
  if (rpg.isAgentWorking) {
    pill.className = 'status-pill working';
    pill.textContent = '⌨️ 搬砖编码中';
  } else if (rpg.cacheBuff) {
    pill.className = 'status-pill buff';
    pill.textContent = `⚡ 缓存暴击 ${telemetry.cacheHitRate}%`;
  } else {
    pill.className = 'status-pill';
    pill.textContent = rpg.isNight ? '🌙 深夜值守' : '🐾 悠闲待机';
  }

  document.querySelectorAll('[data-act="species"]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-val') === profile.species);
  });

  document.getElementById('statsGrid').innerHTML = `
    <div class="stat"><div class="stat-k">今日 Token</div><div class="stat-v">${fmtTok(telemetry.todayTokens)}</div></div>
    <div class="stat"><div class="stat-k">累计 Token</div><div class="stat-v">${fmtTok(telemetry.totalTokens)}</div></div>
    <div class="stat"><div class="stat-k">缓存命中率</div><div class="stat-v" style="color:${rpg.cacheBuff ? '#fbbf24' : 'inherit'}">${telemetry.cacheHitRate}%</div></div>
    <div class="stat"><div class="stat-k">连续活跃</div><div class="stat-v">${telemetry.streak} 天</div></div>
  `;

  document.getElementById('pomoTitle').textContent = state.pomo.mode === 'focus' ? '🍅 番茄专注钟（25m）' : '☕ 短暂休息（5m）';
  document.getElementById('pomoSub').textContent = `已完成 ${profile.pomodorosDone} 个番茄 · 每完成 +80 XP`;
  document.getElementById('pomoClock').textContent = fmtClock(state.pomo.secsLeft);
  document.getElementById('pomoToggleBtn').textContent = state.pomo.running ? '暂停' : '开始';

  document.getElementById('achGrid').innerHTML = achievements
    .map((a) => `
      <div class="ach ${a.unlocked ? 'unlocked' : 'locked'}">
        <span class="ach-icon">${a.icon}</span>
        <div>
          <div class="ach-t">${esc(a.title)}</div>
          <div class="ach-d">${esc(a.desc)}</div>
        </div>
      </div>
    `)
    .join('');
}

document.getElementById('root').addEventListener('click', async (e) => {
  if (e.target.id === 'petCanvas') {
    spawnParticles('#f472b6', 10);
    say(QUOTES[Math.floor(Math.random() * QUOTES.length)]);
    const res = await app.callServerTool({ name: 'app_interact_pet', arguments: { action: 'pat' } });
    if (res?.structuredContent?.ok) { state.snap = res.structuredContent; renderStatsShell(); }
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.getAttribute('data-act');

  if (act === 'feed') {
    spawnParticles('#fbbf24', 12);
    say('🍖 好吃！能量满满 +15 XP！');
    const res = await app.callServerTool({ name: 'app_interact_pet', arguments: { action: 'feed' } });
    if (res?.structuredContent?.ok) { state.snap = res.structuredContent; renderStatsShell(); }
  } else if (act === 'pat') {
    spawnParticles('#f472b6', 10);
    say(QUOTES[Math.floor(Math.random() * QUOTES.length)]);
    const res = await app.callServerTool({ name: 'app_interact_pet', arguments: { action: 'pat' } });
    if (res?.structuredContent?.ok) { state.snap = res.structuredContent; renderStatsShell(); }
  } else if (act === 'species') {
    const sp = el.getAttribute('data-val');
    const names = { neko: 'NekoByte', bot: 'BitBot', fox: 'CodeFox' };
    spawnParticles('#38bdf8', 10);
    const res = await app.callServerTool({ name: 'app_interact_pet', arguments: { action: 'config', species: sp, name: names[sp] } });
    if (res?.structuredContent?.ok) { state.snap = res.structuredContent; say(`已切换为 ${names[sp]}！`); renderStatsShell(); }
  } else if (act === 'theme') {
    const order = ['cyber', 'forest', 'midnight'];
    const cur = state.snap?.profile?.theme || 'cyber';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    const res = await app.callServerTool({ name: 'app_interact_pet', arguments: { action: 'config', theme: next } });
    if (res?.structuredContent?.ok) { state.snap = res.structuredContent; say(`已切换场景：${next}`); renderStatsShell(); }
  } else if (act === 'pomo-toggle') {
    togglePomodoro();
  } else if (act === 'pomo-reset') {
    clearInterval(state.pomo.timerId);
    state.pomo = { running: false, mode: 'focus', secsLeft: 25 * 60, timerId: null };
    renderStatsShell();
  }
});

app.ontoolresult = (res) => {
  if (res?.structuredContent?.ok) {
    state.snap = res.structuredContent;
    renderStatsShell();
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
  if (!state.snap) await refreshSnapshot();
  // Lightweight 10s telemetry refresh (automatically skipped when tab is hidden)
  state.pollTimer = setInterval(refreshSnapshot, 10_000);
}

init();
