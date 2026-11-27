import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const GEMINI_DIR = path.join(HOME, '.gemini');
const CONFIG_DIR = path.join(GEMINI_DIR, 'config');
const GLOBAL_SKILLS_DIR = path.join(CONFIG_DIR, 'skills');
const DISABLED_SKILLS_DIR = path.join(CONFIG_DIR, 'skills-disabled');
const PLUGINS_DIR = path.join(CONFIG_DIR, 'plugins');
const BUILTIN_SKILLS_DIR = path.join(GEMINI_DIR, 'antigravity', 'builtin', 'skills');
const GLOBAL_MCP_PATH = path.join(CONFIG_DIR, 'mcp_config.json');
const GLOBAL_HOOKS_PATH = path.join(CONFIG_DIR, 'hooks.json');
const GLOBAL_GEMINI_MD = path.join(GEMINI_DIR, 'GEMINI.md');
const MIGRATED_MEMORIES_PLUGIN = path.join(PLUGINS_DIR, 'migrated-memories');

// External agent paths (strictly read-only!)
const CODEX_CONFIG_TOML = path.join(HOME, '.codex', 'config.toml');
const CODEX_AGENTS_MD = path.join(HOME, '.codex', 'AGENTS.md');
const AGENTS_SKILLS_DIR = path.join(HOME, '.agents', 'skills');
const CODEX_SKILLS_DIR = path.join(HOME, '.codex', 'skills');
const CLAUDE_JSON = path.join(HOME, '.claude.json');
const CLAUDE_SKILLS_DIR = path.join(HOME, '.claude', 'skills');
const CLAUDE_PROJECTS_DIR = path.join(HOME, '.claude', 'projects');
const CURSOR_MCP_JSON = path.join(HOME, '.cursor', 'mcp.json');
const GEMINI_CLI_SETTINGS = path.join(GEMINI_DIR, 'settings.json');

const ALLOWED_PREVIEW_ROOTS = [
  GEMINI_DIR,
  path.join(HOME, '.codex'),
  path.join(HOME, '.claude'),
  path.join(HOME, '.agents'),
  path.join(HOME, '.cursor'),
];

const BLOCKED_PREVIEW_FILENAMES = new Set([
  'auth.json',
  'auth.json.lock',
  '.claude.json',
  'config.toml',
  'settings.json',
  'mcp_config.json',
  'config.json',
]);

// ---------- Language Server RPC helpers ----------

async function callLsRpc(method, body = {}) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!csrf) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(`http://${lsAddr}/exa.language_server_pb.LanguageServerService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': csrf,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshMcpServer(serverName = '') {
  const payload = serverName ? { serverName } : {};
  const res = await callLsRpc('RefreshMcpServers', payload);
  return { ok: res !== null, serverName: serverName || 'all' };
}

// ---------- Frontmatter & file parsing ----------

function parseFrontmatter(content) {
  const text = String(content || '');
  if (!text.startsWith('---')) {
    return { hasFrontmatter: false, name: '', description: '', trigger: '', globs: '', body: text };
  }
  const endIdx = text.indexOf('\n---', 3);
  if (endIdx === -1) {
    return { hasFrontmatter: false, name: '', description: '', trigger: '', globs: '', body: text };
  }
  const yamlBlock = text.slice(3, endIdx).trim();
  const body = text.slice(endIdx + 4).trim();
  const lines = yamlBlock.split('\n');
  const fields = {};
  let currentKey = null;
  let blockMode = false;

  for (const rawLine of lines) {
    if (blockMode && (/^\s+/.test(rawLine) || rawLine.trim() === '')) {
      fields[currentKey] = ((fields[currentKey] || '') + ' ' + rawLine.trim()).trim();
      continue;
    }
    blockMode = false;
    const m = rawLine.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim();
    let val = m[2].trim();
    if (val === '>' || val === '|-' || val === '>-' || val === '|') {
      currentKey = key;
      blockMode = true;
      fields[key] = '';
    } else {
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      fields[key] = val;
      currentKey = key;
    }
  }
  return {
    hasFrontmatter: true,
    name: fields.name || '',
    description: fields.description || '',
    trigger: fields.trigger || '',
    globs: fields.globs || '',
    body,
  };
}

function estimateTokens(str) {
  if (!str) return 0;
  // Rough blended estimate for Chinese + English text
  return Math.max(1, Math.ceil(str.length / 3.2));
}

function safeReadJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function sanitizeMcpSpec(spec) {
  const isRemote = Boolean(spec?.url || spec?.httpUrl);
  const url = spec?.url || spec?.httpUrl || '';
  const command = spec?.command || '';
  const args = Array.isArray(spec?.args)
    ? spec.args.map((a) => (/token|key|secret|auth|pass|bearer/i.test(String(a)) ? '<redacted>' : String(a)))
    : [];
  const envKeys = spec?.env && typeof spec.env === 'object' ? Object.keys(spec.env) : [];
  const headerKeys =
    spec?.headers && typeof spec.headers === 'object'
      ? Object.keys(spec.headers)
      : spec?.http_headers && typeof spec.http_headers === 'object'
      ? Object.keys(spec.http_headers)
      : [];
  const envHeaderKeys =
    spec?.env_http_headers && typeof spec.env_http_headers === 'object' ? Object.keys(spec.env_http_headers) : [];
  const variableNames = Array.isArray(spec?.variables) ? spec.variables.map((v) => v?.name).filter(Boolean) : [];
  if (spec?.bearer_token_env_var) variableNames.push(spec.bearer_token_env_var);

  return {
    transport: isRemote ? 'http' : 'stdio',
    command,
    args,
    url,
    cwd: spec?.cwd || '',
    disabled: spec?.disabled === true || spec?.enabled === false,
    envKeys,
    headerKeys: [...new Set([...headerKeys, ...envHeaderKeys])],
    variableNames: [...new Set(variableNames)],
  };
}

// ---------- Minimal TOML parser for Codex [mcp_servers.*] ----------

function parseTomlValue(raw) {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    try {
      return JSON.parse(s);
    } catch {
      const inner = s.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(',').map((item) => parseTomlValue(item));
    }
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const out = {};
    const inner = s.slice(1, -1).trim();
    if (!inner) return out;
    // simple key = val pairs inside inline table
    const parts = inner.match(/(?:[^,"']+|"[^"]*"|'[^']*')+/g) || [];
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      const k = part.slice(0, eq).trim().replace(/^["']|["']$/g, '');
      const v = parseTomlValue(part.slice(eq + 1));
      out[k] = v;
    }
    return out;
  }
  return s;
}

function parseCodexMcpToml(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  const servers = {};
  let currentServer = null;
  let currentSub = null;

  for (const rawLine of lines) {
    // Strip comments outside quotes (simple heuristic)
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      const sec = secMatch[1].trim();
      const parts = sec.split('.').map((p) => p.trim().replace(/^["']|["']$/g, ''));
      if (parts[0] === 'mcp_servers' && parts[1]) {
        currentServer = parts[1];
        currentSub = parts.length > 2 ? parts.slice(2).join('.') : null;
        if (!servers[currentServer]) servers[currentServer] = {};
        if (currentSub && !servers[currentServer][currentSub]) {
          servers[currentServer][currentSub] = {};
        }
      } else {
        currentServer = null;
        currentSub = null;
      }
      continue;
    }

    if (!currentServer) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim().replace(/^["']|["']$/g, '');
    // Strip trailing inline comment if not inside quotes
    let valPart = line.slice(eq + 1).trim();
    let inQuotes = false;
    let quoteChar = '';
    for (let i = 0; i < valPart.length; i++) {
      const ch = valPart[i];
      if (inQuotes) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === quoteChar) inQuotes = false;
      } else {
        if (ch === '"' || ch === "'") {
          inQuotes = true;
          quoteChar = ch;
        } else if (ch === '#') {
          valPart = valPart.slice(0, i).trim();
          break;
        }
      }
    }
    const v = parseTomlValue(valPart);
    if (currentSub) {
      servers[currentServer][currentSub][k] = v;
    } else {
      servers[currentServer][k] = v;
    }
  }
  return servers;
}

// ---------- Scanning Skills / MCPs / Plugins / Rules ----------

function scanSkillsDir(rootDir, { scope, enabled, pluginName = null, source = 'antigravity' }) {
  if (!fs.existsSync(rootDir)) return [];
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const d of entries) {
    if (d.name.startsWith('.')) continue;
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    const dirPath = path.join(rootDir, d.name);
    let isDir = false;
    try {
      isDir = fs.statSync(dirPath).isDirectory();
    } catch {
      continue;
    }
    if (!isDir) continue;
    const skillMd = path.join(dirPath, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    try {
      const stat = fs.statSync(skillMd);
      const isSymlink = d.isSymbolicLink();
      const raw = fs.readFileSync(skillMd, 'utf8');
      const fm = parseFrontmatter(raw);
      const name = fm.name || d.name;
      const desc = fm.description || fm.body.split('\n').find((l) => l.trim() && !l.startsWith('#')) || '';
      const hasScripts = fs.existsSync(path.join(dirPath, 'scripts'));
      const hasRefs = fs.existsSync(path.join(dirPath, 'references'));
      out.push({
        id: `${scope}:${pluginName || 'root'}:${d.name}`,
        dirName: d.name,
        name,
        description: desc.slice(0, 240),
        scope, // 'global' | 'plugin' | 'builtin' | 'external'
        source,
        pluginName,
        enabled,
        isSymlink,
        filePath: skillMd,
        dirPath,
        bytes: stat.size,
        promptTokens: estimateTokens(`${name}: ${desc}`),
        bodyTokens: estimateTokens(raw),
        hasFrontmatter: fm.hasFrontmatter,
        hasScripts,
        hasRefs,
        updatedAt: new Date(stat.mtimeMs).toISOString(),
      });
    } catch {}
  }
  return out;
}

let inventoryCache = { data: null, at: 0 };

export function invalidateInventoryCache() {
  inventoryCache = { data: null, at: 0 };
}

export async function scanInventory(force = false) {
  if (!force && inventoryCache.data && Date.now() - inventoryCache.at < 3_000) {
    return inventoryCache.data;
  }
  const [lsPluginsRes, lsMcpRes] = await Promise.all([
    callLsRpc('GetAllPlugins', {}),
    callLsRpc('GetMcpServerStates', {}),
  ]);

  const lsPluginMap = new Map();
  for (const p of lsPluginsRes?.plugins || []) {
    const dir = p.path ? path.basename(p.path) : p.name;
    lsPluginMap.set(dir, p);
  }

  const lsMcpMap = new Map();
  for (const st of lsMcpRes?.states || []) {
    const name = st?.spec?.serverName;
    if (name) {
      lsMcpMap.set(name, {
        status: st.status || 'UNKNOWN',
        error: st.error || '',
        tools: (st.tools || []).map((t) => ({
          name: t.name,
          description: (t.description || '').slice(0, 140),
        })),
        toolErrors: st.toolErrors || [],
        spec: st.spec || {},
      });
    }
  }

  // 1. Plugins
  const plugins = [];
  const seenPluginDirs = new Set();

  if (fs.existsSync(PLUGINS_DIR)) {
    for (const d of fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const pDir = path.join(PLUGINS_DIR, d.name);
      const manifestPath = path.join(pDir, 'plugin.json');
      if (!fs.existsSync(manifestPath)) continue;
      seenPluginDirs.add(d.name);
      const manifest = safeReadJson(manifestPath) || {};
      const lsInfo = lsPluginMap.get(d.name);
      const disabled = Boolean(lsInfo ? lsInfo.disabled : manifest.disabled);
      const pSkills = scanSkillsDir(path.join(pDir, 'skills'), {
        scope: 'plugin',
        enabled: !disabled,
        pluginName: d.name,
      });
      const pMcpJson = safeReadJson(path.join(pDir, 'mcp_config.json'));
      const pMcpNames = Object.keys(pMcpJson?.mcpServers || {});
      const pRulesDir = path.join(pDir, 'rules');
      const pRules = fs.existsSync(pRulesDir)
        ? fs.readdirSync(pRulesDir).filter((f) => f.endsWith('.md')).map((f) => path.join(pRulesDir, f))
        : [];
      const pAgentsDir = path.join(pDir, 'agents');
      const pAgents = fs.existsSync(pAgentsDir)
        ? fs.readdirSync(pAgentsDir).filter((f) => f.endsWith('.md'))
        : [];
      const hasHooks = fs.existsSync(path.join(pDir, 'hooks.json'));

      plugins.push({
        dir: d.name,
        name: manifest.name || d.name,
        displayName: manifest.displayName || manifest.name || d.name,
        version: manifest.version || '',
        description: manifest.description || '',
        disabled,
        isBuiltin: false,
        path: pDir,
        manifestPath,
        skillCount: pSkills.length,
        skillNames: pSkills.map((s) => s.name),
        mcpCount: pMcpNames.length,
        mcpNames: pMcpNames.map((m) => `${manifest.name || d.name}_${m}`),
        ruleCount: pRules.length,
        rulePaths: pRules,
        agentCount: pAgents.length,
        hasHooks,
        _skills: pSkills,
        _mcpJson: pMcpJson,
      });
    }
  }

  // Add built-in plugins discovered via LS
  for (const [dir, p] of lsPluginMap.entries()) {
    if (seenPluginDirs.has(dir)) continue;
    plugins.push({
      dir,
      name: p.name || dir,
      displayName: p.displayName || p.name || dir,
      version: p.version || '',
      description: p.description || '',
      disabled: Boolean(p.disabled),
      isBuiltin: Boolean(p.path && p.path.includes('/builtin/')),
      path: p.path || '',
      manifestPath: p.path ? path.join(p.path, 'plugin.json') : '',
      skillCount: (p.skills || []).length,
      skillNames: (p.skills || []).map((s) => s.name),
      mcpCount: (p.mcpServers || []).length,
      mcpNames: (p.mcpServers || []).map((m) => m.serverName),
      ruleCount: (p.rules || []).length,
      rulePaths: (p.rules || []).map((r) => r.absolutePath).filter(Boolean),
      agentCount: (p.agents || []).length,
      hasHooks: Boolean(p.hooksJson && p.hooksJson.length > 0),
      _skills: [],
      _mcpJson: null,
    });
  }

  // 2. Skills (Global active + Global disabled + Plugin + Built-in)
  const globalActiveSkills = scanSkillsDir(GLOBAL_SKILLS_DIR, { scope: 'global', enabled: true });
  const globalDisabledSkills = scanSkillsDir(DISABLED_SKILLS_DIR, { scope: 'global', enabled: false });
  const pluginSkills = plugins.flatMap((p) => p._skills || []);
  const builtinSkills = scanSkillsDir(BUILTIN_SKILLS_DIR, { scope: 'builtin', enabled: true });

  const skills = [...globalActiveSkills, ...globalDisabledSkills, ...pluginSkills, ...builtinSkills].sort((a, b) => {
    const order = { global: 0, plugin: 1, builtin: 2 };
    if (order[a.scope] !== order[b.scope]) return order[a.scope] - order[b.scope];
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  // 3. MCP Servers (Global + Plugin + any extra live LS states)
  const mcps = [];
  const seenMcpNames = new Set();

  const globalMcpJson = safeReadJson(GLOBAL_MCP_PATH);
  for (const [name, spec] of Object.entries(globalMcpJson?.mcpServers || {})) {
    seenMcpNames.add(name);
    const live = lsMcpMap.get(name);
    const sanitized = sanitizeMcpSpec(spec);
    mcps.push({
      id: `global:${name}`,
      name,
      originalName: name,
      scope: 'global',
      pluginName: null,
      configPath: GLOBAL_MCP_PATH,
      ...sanitized,
      status: sanitized.disabled ? 'DISABLED' : live?.status || 'NOT_CONNECTED',
      error: live?.error || '',
      tools: live?.tools || [],
      toolCount: live?.tools?.length || 0,
    });
  }

  for (const p of plugins) {
    const servers = p._mcpJson?.mcpServers || {};
    for (const [origName, spec] of Object.entries(servers)) {
      const namespaced = `${p.name}_${origName}`;
      seenMcpNames.add(namespaced);
      const live = lsMcpMap.get(namespaced);
      const sanitized = sanitizeMcpSpec(spec);
      const effDisabled = p.disabled || sanitized.disabled;
      mcps.push({
        id: `plugin:${namespaced}`,
        name: namespaced,
        originalName: origName,
        scope: 'plugin',
        pluginName: p.dir,
        configPath: path.join(p.path, 'mcp_config.json'),
        ...sanitized,
        disabled: effDisabled,
        status: effDisabled ? 'DISABLED' : live?.status || 'NOT_CONNECTED',
        error: live?.error || '',
        tools: live?.tools || [],
        toolCount: live?.tools?.length || 0,
      });
    }
  }

  for (const [name, live] of lsMcpMap.entries()) {
    if (seenMcpNames.has(name)) continue;
    const sanitized = sanitizeMcpSpec(live.spec);
    mcps.push({
      id: `live:${name}`,
      name,
      originalName: live.spec?.originalServerName || name,
      scope: live.spec?.pluginName ? 'plugin' : 'global',
      pluginName: live.spec?.pluginName || null,
      configPath: live.spec?.configPath || '',
      ...sanitized,
      status: live.status,
      error: live.error,
      tools: live.tools,
      toolCount: live.tools.length,
    });
  }

  // 4. Rules & Hooks
  const rules = [];
  if (fs.existsSync(GLOBAL_GEMINI_MD)) {
    const raw = fs.readFileSync(GLOBAL_GEMINI_MD, 'utf8');
    rules.push({
      id: 'global:GEMINI.md',
      name: 'GEMINI.md',
      scope: 'global',
      trigger: 'always_on',
      globs: '',
      filePath: GLOBAL_GEMINI_MD,
      bytes: Buffer.byteLength(raw, 'utf8'),
      tokens: estimateTokens(raw),
      preview: raw.slice(0, 200),
    });
  }
  for (const p of plugins) {
    for (const rp of p.rulePaths || []) {
      if (!fs.existsSync(rp)) continue;
      const raw = fs.readFileSync(rp, 'utf8');
      const fm = parseFrontmatter(raw);
      rules.push({
        id: `plugin:${p.dir}:${path.basename(rp)}`,
        name: `${p.dir}/${path.basename(rp)}`,
        scope: 'plugin',
        pluginName: p.dir,
        enabled: !p.disabled,
        trigger: fm.trigger || 'always_on',
        globs: fm.globs || '',
        filePath: rp,
        bytes: Buffer.byteLength(raw, 'utf8'),
        tokens: estimateTokens(raw),
        preview: fm.body.slice(0, 200),
      });
    }
  }

  const hooksJson = safeReadJson(GLOBAL_HOOKS_PATH);
  const hooks = hooksJson?.hooks
    ? Object.entries(hooksJson.hooks).map(([event, list]) => ({
        event,
        count: Array.isArray(list) ? list.length : 1,
        filePath: GLOBAL_HOOKS_PATH,
      }))
    : [];

  // 5. External sources comparison (Codex, Claude Code, Cursor, Gemini CLI)
  const installedSkillNames = new Set(skills.map((s) => s.dirName));
  const installedMcpNames = new Set(mcps.map((m) => m.originalName));

  const externalSkills = [];
  const seenExtSkills = new Set();
  for (const [dir, srcLabel] of [
    [AGENTS_SKILLS_DIR, 'codex'],
    [CODEX_SKILLS_DIR, 'codex'],
    [CLAUDE_SKILLS_DIR, 'claude'],
  ]) {
    const found = scanSkillsDir(dir, { scope: 'external', enabled: true, source: srcLabel });
    for (const s of found) {
      if (seenExtSkills.has(s.dirName)) continue;
      seenExtSkills.add(s.dirName);
      externalSkills.push({
        ...s,
        installed: installedSkillNames.has(s.dirName),
      });
    }
  }
  externalSkills.sort((a, b) => Number(a.installed) - Number(b.installed) || a.dirName.localeCompare(b.dirName));

  const externalMcps = [];
  const seenExtMcps = new Set();

  // Codex MCPs
  const codexMcps = parseCodexMcpToml(CODEX_CONFIG_TOML);
  for (const [name, spec] of Object.entries(codexMcps)) {
    seenExtMcps.add(name);
    const sanitized = sanitizeMcpSpec(spec);
    let warning = '';
    if (name === 'node_repl' || (sanitized.command || '').includes('ChatGPT.app')) {
      warning = '依赖 Codex / ChatGPT.app 内部运行时，不建议迁入';
    } else if (name === 'computer-use' || (sanitized.command || '').startsWith('./')) {
      warning = '依赖 Codex 内部相对路径应用且原配置已禁用，不建议迁入';
    } else if (sanitized.url && sanitized.url.endsWith('/sse')) {
      warning = '旧版 SSE 协议，可能需要通过 mcp-remote 桥接';
    }
    externalMcps.push({
      id: `codex:${name}`,
      name,
      source: 'codex',
      ...sanitized,
      installed: installedMcpNames.has(name),
      warning,
    });
  }

  // Claude user MCPs
  const claudeJson = safeReadJson(CLAUDE_JSON);
  for (const [name, spec] of Object.entries(claudeJson?.mcpServers || {})) {
    if (seenExtMcps.has(name)) continue;
    seenExtMcps.add(name);
    const sanitized = sanitizeMcpSpec(spec);
    externalMcps.push({
      id: `claude:${name}`,
      name,
      source: 'claude',
      ...sanitized,
      installed: installedMcpNames.has(name),
      warning: spec?.type === 'sse' || (sanitized.url || '').endsWith('/sse') ? '旧版 SSE 协议' : '',
    });
  }

  // Cursor & Gemini CLI MCPs
  for (const [fp, src] of [
    [CURSOR_MCP_JSON, 'cursor'],
    [GEMINI_CLI_SETTINGS, 'gemini-cli'],
  ]) {
    const j = safeReadJson(fp);
    for (const [name, spec] of Object.entries(j?.mcpServers || {})) {
      if (seenExtMcps.has(name)) continue;
      seenExtMcps.add(name);
      const sanitized = sanitizeMcpSpec(spec);
      externalMcps.push({
        id: `${src}:${name}`,
        name,
        source: src,
        ...sanitized,
        installed: installedMcpNames.has(name),
        warning: '',
      });
    }
  }

  // External Rules & Memories
  const externalMemories = [];
  if (fs.existsSync(CODEX_AGENTS_MD)) {
    const stat = fs.statSync(CODEX_AGENTS_MD);
    const targetRule = path.join(MIGRATED_MEMORIES_PLUGIN, 'rules', 'codex-agents.md');
    externalMemories.push({
      id: 'codex-agents-md',
      name: 'Codex 全局开发规范 (AGENTS.md)',
      source: 'codex',
      kind: 'global-rule',
      trigger: 'always_on',
      filePath: CODEX_AGENTS_MD,
      bytes: stat.size,
      fileCount: 1,
      description: '包含 Global Development Guidelines、Simplicity First、Java/Maven 与 Git 规范（导入时自动去除重复的 codebase-memory-mcp 段）',
      installed: fs.existsSync(targetRule),
      targetPath: targetRule,
    });
  }

  if (fs.existsSync(CLAUDE_PROJECTS_DIR)) {
    for (const pd of fs.readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true })) {
      if (!pd.isDirectory()) continue;
      const memDir = path.join(CLAUDE_PROJECTS_DIR, pd.name, 'memory');
      if (!fs.existsSync(memDir)) continue;
      const mdFiles = fs.readdirSync(memDir).filter((f) => f.endsWith('.md')).sort();
      if (!mdFiles.length) continue;
      const totalBytes = mdFiles.reduce((acc, f) => acc + fs.statSync(path.join(memDir, f)).size, 0);
      const shortProj = pd.name.split('-').slice(-3).join('-') || pd.name;
      const safeSlug = pd.name.replace(/[^a-zA-Z0-9_-]/g, '').slice(-40).toLowerCase();
      const targetRule = path.join(MIGRATED_MEMORIES_PLUGIN, 'rules', `claude-memory-${safeSlug}.md`);
      externalMemories.push({
        id: `claude-memory:${pd.name}`,
        projectDirName: pd.name,
        name: `Claude 项目记忆 (${shortProj})`,
        source: 'claude',
        kind: 'project-memory',
        trigger: 'glob',
        filePath: path.join(memDir, mdFiles.includes('MEMORY.md') ? 'MEMORY.md' : mdFiles[0]),
        memoryDir: memDir,
        files: mdFiles,
        fileCount: mdFiles.length,
        bytes: totalBytes,
        description: `包含 ${mdFiles.length} 份记忆文档：${mdFiles.join(', ')}。导入为按目录 glob 触发规则，仅在该项目内自动生效。`,
        installed: fs.existsSync(targetRule),
        targetPath: targetRule,
      });
    }
  }

  const cleanPlugins = plugins.map(({ _skills, _mcpJson, ...rest }) => rest);

  const summary = {
    totalSkills: skills.length,
    activeSkills: skills.filter((s) => s.enabled).length,
    globalSkills: skills.filter((s) => s.scope === 'global').length,
    disabledGlobalSkills: skills.filter((s) => s.scope === 'global' && !s.enabled).length,
    pluginSkills: skills.filter((s) => s.scope === 'plugin').length,
    builtinSkills: skills.filter((s) => s.scope === 'builtin').length,
    estimatedSkillHeaderTokens: skills.filter((s) => s.enabled).reduce((a, s) => a + s.promptTokens, 0),
    totalMcps: mcps.length,
    readyMcps: mcps.filter((m) => m.status === 'MCP_SERVER_STATUS_READY').length,
    totalMcpTools: mcps.reduce((a, m) => a + (m.toolCount || 0), 0),
    totalPlugins: cleanPlugins.length,
    totalRules: rules.length,
    importableSkills: externalSkills.filter((s) => !s.installed).length,
    importableMcps: externalMcps.filter((m) => !m.installed && !m.warning).length,
    importableMemories: externalMemories.filter((m) => !m.installed).length,
  };

  const result = {
    ok: true,
    scannedAt: new Date().toISOString(),
    summary,
    skills,
    mcps,
    plugins: cleanPlugins,
    rules,
    hooks,
    external: {
      skills: externalSkills,
      mcps: externalMcps,
      memories: externalMemories,
    },
  };
  inventoryCache = { data: result, at: Date.now() };
  return result;
}

// ---------- Safe Preview & Mutation Actions ----------

export function readFilePreview(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: false, error: 'Missing filePath' };
  }
  const resolved = path.resolve(filePath);
  const allowed = ALLOWED_PREVIEW_ROOTS.some((root) => resolved.startsWith(root + path.sep));
  if (!allowed) {
    return { ok: false, error: '路径不在允许的 Agent 配置目录内' };
  }
  if (BLOCKED_PREVIEW_FILENAMES.has(path.basename(resolved))) {
    return { ok: false, error: '该配置文件可能包含密钥，出于安全原因禁止在面板内预览原文' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: '文件不存在' };
  }
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    return { ok: false, error: '目标是目录而非文件' };
  }
  const raw = fs.readFileSync(resolved, 'utf8');
  const maxLen = 20000;
  return {
    ok: true,
    filePath: resolved,
    name: path.basename(resolved),
    bytes: stat.size,
    truncated: raw.length > maxLen,
    content: raw.length > maxLen ? raw.slice(0, maxLen) + '\n\n…(内容过长已截断)' : raw,
  };
}

function assertSafeDirName(name) {
  if (!name || typeof name !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(name) || name.includes('..')) {
    throw new Error(`Invalid name: ${name}`);
  }
}

export function toggleGlobalSkill(dirName, enable) {
  assertSafeDirName(dirName);
  const activePath = path.join(GLOBAL_SKILLS_DIR, dirName);
  const disabledPath = path.join(DISABLED_SKILLS_DIR, dirName);

  if (enable) {
    if (!fs.existsSync(disabledPath)) {
      return { ok: false, error: `未找到已停用的全局 Skill: ${dirName}` };
    }
    if (fs.existsSync(activePath)) {
      return { ok: false, error: `目标已存在: ${dirName}` };
    }
    fs.mkdirSync(GLOBAL_SKILLS_DIR, { recursive: true });
    fs.renameSync(disabledPath, activePath);
    return { ok: true, message: `已启用 Skill「${dirName}」，下一轮对话生效` };
  } else {
    if (!fs.existsSync(activePath)) {
      return { ok: false, error: `未找到已启用的全局 Skill: ${dirName}` };
    }
    fs.mkdirSync(DISABLED_SKILLS_DIR, { recursive: true });
    if (fs.existsSync(disabledPath)) {
      fs.rmSync(disabledPath, { recursive: true, force: true });
    }
    fs.renameSync(activePath, disabledPath);
    return { ok: true, message: `已停用 Skill「${dirName}」（移至 skills-disabled/，随时可一键恢复）` };
  }
}

export function deleteGlobalSkill(dirName) {
  assertSafeDirName(dirName);
  const activePath = path.join(GLOBAL_SKILLS_DIR, dirName);
  const disabledPath = path.join(DISABLED_SKILLS_DIR, dirName);
  let removed = false;
  if (fs.existsSync(activePath)) {
    fs.rmSync(activePath, { recursive: true, force: true });
    removed = true;
  }
  if (fs.existsSync(disabledPath)) {
    fs.rmSync(disabledPath, { recursive: true, force: true });
    removed = true;
  }
  if (!removed) return { ok: false, error: `未找到全局 Skill: ${dirName}` };
  return { ok: true, message: `已删除全局 Skill「${dirName}」` };
}

export function importExternalSkill(dirName, source = 'codex') {
  assertSafeDirName(dirName);
  const candidates =
    source === 'claude'
      ? [path.join(CLAUDE_SKILLS_DIR, dirName)]
      : [path.join(AGENTS_SKILLS_DIR, dirName), path.join(CODEX_SKILLS_DIR, dirName), path.join(CLAUDE_SKILLS_DIR, dirName)];

  const srcDir = candidates.find((p) => fs.existsSync(path.join(p, 'SKILL.md')));
  if (!srcDir) {
    return { ok: false, error: `未在外部目录找到 Skill: ${dirName}` };
  }
  const dstDir = path.join(GLOBAL_SKILLS_DIR, dirName);
  if (fs.existsSync(dstDir)) {
    return { ok: false, error: `Antigravity 全局 Skills 中已存在「${dirName}」` };
  }

  fs.mkdirSync(GLOBAL_SKILLS_DIR, { recursive: true });
  fs.cpSync(srcDir, dstDir, { recursive: true });

  // Ensure valid frontmatter with name + non-empty description
  const skillMdPath = path.join(dstDir, 'SKILL.md');
  const raw = fs.readFileSync(skillMdPath, 'utf8');
  const fm = parseFrontmatter(raw);
  if (!fm.hasFrontmatter || !fm.name || !fm.description) {
    const firstLine =
      fm.body
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').trim())
        .find((l) => l.length > 0) || `Imported skill ${dirName}`;
    const desc = (fm.description || firstLine).replace(/"/g, '\\"').slice(0, 220);
    const fixed = `---\nname: ${dirName}\ndescription: "${desc}"\n---\n\n${fm.body}\n`;
    fs.writeFileSync(skillMdPath, fixed, 'utf8');
  }

  return { ok: true, message: `已导入 Skill「${dirName}」到 ~/.gemini/config/skills/${dirName}/（下一轮对话自动可用）` };
}

function readOrInitGlobalMcp() {
  const existing = safeReadJson(GLOBAL_MCP_PATH);
  if (existing && typeof existing === 'object') {
    if (!existing.mcpServers || typeof existing.mcpServers !== 'object') existing.mcpServers = {};
    return existing;
  }
  return { mcpServers: {} };
}

function writeGlobalMcp(obj) {
  fs.mkdirSync(path.dirname(GLOBAL_MCP_PATH), { recursive: true });
  fs.writeFileSync(GLOBAL_MCP_PATH, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

export async function toggleGlobalMcp(serverName, enable) {
  const cfg = readOrInitGlobalMcp();
  if (!cfg.mcpServers[serverName]) {
    return { ok: false, error: `全局 mcp_config.json 中未找到「${serverName}」` };
  }
  if (enable) {
    delete cfg.mcpServers[serverName].disabled;
  } else {
    cfg.mcpServers[serverName].disabled = true;
  }
  writeGlobalMcp(cfg);
  await refreshMcpServer(serverName);
  return { ok: true, message: `已${enable ? '启用' : '停用'}全局 MCP「${serverName}」并触发重载` };
}

export async function deleteGlobalMcp(serverName) {
  const cfg = readOrInitGlobalMcp();
  if (!cfg.mcpServers[serverName]) {
    return { ok: false, error: `全局 mcp_config.json 中未找到「${serverName}」` };
  }
  delete cfg.mcpServers[serverName];
  writeGlobalMcp(cfg);
  await refreshMcpServer();
  return { ok: true, message: `已从全局 mcp_config.json 移除「${serverName}」` };
}

function convertExternalMcpSpec(spec, source) {
  const out = {};
  if (spec.url || spec.httpUrl) {
    out.url = spec.url || spec.httpUrl;
    const headers = { ...(spec.headers || {}), ...(spec.http_headers || {}) };
    if (spec.env_http_headers && typeof spec.env_http_headers === 'object') {
      for (const [hk, envVar] of Object.entries(spec.env_http_headers)) {
        headers[hk] = `\${${envVar}}`;
      }
    }
    if (spec.bearer_token_env_var) {
      headers.Authorization = `Bearer \${${spec.bearer_token_env_var}}`;
    }
    if (Object.keys(headers).length) out.headers = headers;
  } else if (spec.command) {
    out.command = spec.command;
    if (Array.isArray(spec.args) && spec.args.length) out.args = spec.args;
    if (spec.cwd) {
      out.cwd = spec.cwd.replace(/^~(?=\/|$)/, HOME);
    }
    if (spec.env && typeof spec.env === 'object') {
      const cleanedEnv = {};
      for (const [k, v] of Object.entries(spec.env)) {
        const sv = String(v);
        if (sv === `\${${k}}` || sv === `$${k}` || sv === `\${env:${k}}`) continue;
        cleanedEnv[k] = sv;
      }
      if (Object.keys(cleanedEnv).length) out.env = cleanedEnv;
    }
  }
  if (spec.disabled === true || spec.enabled === false) {
    out.disabled = true;
  }
  return out;
}

export async function importExternalMcp(serverName, source = 'codex') {
  let rawSpec = null;
  if (source === 'codex') {
    rawSpec = parseCodexMcpToml(CODEX_CONFIG_TOML)[serverName];
  } else if (source === 'claude') {
    rawSpec = safeReadJson(CLAUDE_JSON)?.mcpServers?.[serverName];
  } else if (source === 'cursor') {
    rawSpec = safeReadJson(CURSOR_MCP_JSON)?.mcpServers?.[serverName];
  } else if (source === 'gemini-cli') {
    rawSpec = safeReadJson(GEMINI_CLI_SETTINGS)?.mcpServers?.[serverName];
  }

  if (!rawSpec) {
    return { ok: false, error: `未在 ${source} 配置中找到 MCP「${serverName}」` };
  }

  const cfg = readOrInitGlobalMcp();
  if (cfg.mcpServers[serverName]) {
    return { ok: false, error: `全局 mcp_config.json 已存在「${serverName}」` };
  }

  cfg.mcpServers[serverName] = convertExternalMcpSpec(rawSpec, source);
  writeGlobalMcp(cfg);
  await refreshMcpServer(serverName);
  return { ok: true, message: `已从 ${source} 导入 MCP「${serverName}」到全局 mcp_config.json 并触发连接` };
}

function ensureMigratedMemoriesPlugin() {
  fs.mkdirSync(path.join(MIGRATED_MEMORIES_PLUGIN, 'rules'), { recursive: true });
  const manifestPath = path.join(MIGRATED_MEMORIES_PLUGIN, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    const manifest = {
      name: 'migrated-memories',
      displayName: 'Migrated Rules & Memories',
      version: '1.0.0',
      description: 'Development guidelines and project memories selectively imported from Codex and Claude Code.',
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }
}

export function importExternalMemory(memoryId) {
  if (memoryId === 'codex-agents-md') {
    if (!fs.existsSync(CODEX_AGENTS_MD)) {
      return { ok: false, error: '未找到 ~/.codex/AGENTS.md' };
    }
    ensureMigratedMemoriesPlugin();
    let content = fs.readFileSync(CODEX_AGENTS_MD, 'utf8');
    // Remove duplicate codebase-memory-mcp block already in ~/.gemini/GEMINI.md
    content = content.replace(/<!--\s*codebase-memory-mcp:start\s*-->[\s\S]*?<!--\s*codebase-memory-mcp:end\s*-->/g, '').trim();
    const out = `---\ntrigger: always_on\n---\n\n${content}\n`;
    const targetPath = path.join(MIGRATED_MEMORIES_PLUGIN, 'rules', 'codex-agents.md');
    fs.writeFileSync(targetPath, out, 'utf8');
    return {
      ok: true,
      message: '已导入 Codex AGENTS.md 到 migrated-memories 插件（自动去重了 codebase-memory-mcp 段落，可在插件页随时开关）',
    };
  }

  if (memoryId.startsWith('claude-memory:')) {
    const projDirName = memoryId.slice('claude-memory:'.length);
    assertSafeDirName(projDirName);
    const memDir = path.join(CLAUDE_PROJECTS_DIR, projDirName, 'memory');
    if (!fs.existsSync(memDir)) {
      return { ok: false, error: `未找到 Claude 项目记忆目录: ${projDirName}` };
    }
    const mdFiles = fs.readdirSync(memDir).filter((f) => f.endsWith('.md')).sort();
    if (!mdFiles.length) {
      return { ok: false, error: '记忆目录为空' };
    }
    // Infer project folder segment for glob scoping (e.g. my-project-repo)
    const segments = projDirName.split('-').filter(Boolean);
    const tailSlug = segments.slice(-3).join('-');
    const safeSlug = projDirName.replace(/[^a-zA-Z0-9_-]/g, '').slice(-40).toLowerCase();

    const sections = [
      `# Imported Claude Code Project Memory (${tailSlug})`,
      '',
      '> Migrated from `~/.claude/projects/' + projDirName + '/memory/`.',
      '',
    ];
    // Put MEMORY.md first if present
    const ordered = mdFiles.includes('MEMORY.md')
      ? ['MEMORY.md', ...mdFiles.filter((f) => f !== 'MEMORY.md')]
      : mdFiles;
    for (const f of ordered) {
      const body = fs.readFileSync(path.join(memDir, f), 'utf8').trim();
      sections.push(`## ${f}\n\n${body}\n`);
    }
    const fullContent = `---\ntrigger: glob\nglobs: "**/*${tailSlug}*/**"\n---\n\n${sections.join('\n')}`;
    ensureMigratedMemoriesPlugin();
    const targetPath = path.join(MIGRATED_MEMORIES_PLUGIN, 'rules', `claude-memory-${safeSlug}.md`);
    fs.writeFileSync(targetPath, fullContent, 'utf8');
    return {
      ok: true,
      message: `已将 ${ordered.length} 份 Claude 项目记忆导入为 glob 触发规则（仅命中 ${tailSlug} 时加载）`,
    };
  }

  return { ok: false, error: `未知的记忆 ID: ${memoryId}` };
}

export function deleteImportedMemory(filePath) {
  if (!filePath || typeof filePath !== 'string') return { ok: false, error: 'Missing filePath' };
  const resolved = path.resolve(filePath);
  const allowedDir = path.join(MIGRATED_MEMORIES_PLUGIN, 'rules');
  if (!resolved.startsWith(allowedDir + path.sep)) {
    return { ok: false, error: '仅允许移除 migrated-memories 插件中的已导入记忆规则' };
  }
  if (!fs.existsSync(resolved)) return { ok: false, error: '文件不存在' };
  fs.unlinkSync(resolved);
  return { ok: true, message: `已移除已导入记忆规则 ${path.basename(resolved)}` };
}
