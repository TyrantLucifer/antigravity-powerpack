import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRAIN_DIRS = [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

const EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
]);

const TEXT_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.py', '.java', '.kt', '.rs',
  '.c', '.cpp', '.h', '.hpp', '.cs', '.rb', '.php', '.swift', '.scala',
  '.json', '.yaml', '.yml', '.toml', '.xml', '.sql', '.proto', '.graphql',
  '.md', '.html', '.css', '.scss', '.sh', '.bash', '.zsh', '.dockerfile', '.env', '.txt',
]);

function stripJsonQuotes(val) {
  if (typeof val !== 'string') return String(val ?? '');
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    try {
      return JSON.parse(val);
    } catch {
      return val.slice(1, -1);
    }
  }
  return val;
}

function runGit(repoRoot, args, maxBuffer = 4 * 1024 * 1024) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

function findGitRootFromPath(targetPath) {
  if (!targetPath) return null;
  let cur = targetPath;
  try {
    if (!fs.existsSync(cur)) {
      cur = path.dirname(cur);
    }
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
      cur = path.dirname(cur);
    }
  } catch {
    return null;
  }
  const home = os.homedir();
  for (let depth = 0; depth < 12; depth++) {
    if (!cur || cur === '/' || cur === home) break;
    if (fs.existsSync(path.join(cur, '.git'))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export function readActiveContext(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'active_context.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function loadSavedRepos(dataDir) {
  try {
    const arr = JSON.parse(fs.readFileSync(path.join(dataDir, 'saved_repos.json'), 'utf8'));
    return Array.isArray(arr) ? arr.filter((p) => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

export function addSavedRepo(dataDir, repoPath) {
  const root = findGitRootFromPath(repoPath) || (fs.existsSync(repoPath) ? path.resolve(repoPath) : null);
  if (!root) return { ok: false, error: `路径不存在或不是有效目录: ${repoPath}` };
  fs.mkdirSync(dataDir, { recursive: true });
  const existing = loadSavedRepos(dataDir);
  const next = [root, ...existing.filter((p) => p !== root)].slice(0, 15);
  const file = path.join(dataDir, 'saved_repos.json');
  fs.writeFileSync(file, JSON.stringify(next, null, 2));
  return { ok: true, repoRoot: root, savedRepos: next };
}

const transcriptActivityCache = new Map(); // filePath -> { mtimeMs, size, candidatePaths, edits }
let discoverReposCache = { at: 0, key: '', repos: [] };

function parseTranscriptActivity(sess) {
  try {
    const stat = fs.statSync(sess.filePath);
    const cached = transcriptActivityCache.get(sess.filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached;
    }
    const candidatePaths = [];
    const edits = []; // [{ absPath, toolName, createdAt }]
    const lines = fs.readFileSync(sess.filePath, 'utf8').split('\n');
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      let obj;
      try {
        obj = JSON.parse(t);
      } catch {
        continue;
      }
      if (obj.type !== 'PLANNER_RESPONSE' || !Array.isArray(obj.tool_calls)) continue;
      for (const tc of obj.tool_calls) {
        const toolName = tc?.name || '';
        const args = tc?.args || {};
        const rawPath = args.Path || args.path || args.TargetFile || args.FilePath || args.AbsolutePath;
        if (!rawPath) continue;
        const absPath = stripJsonQuotes(rawPath);
        if (!absPath.startsWith('/')) continue;
        candidatePaths.push(absPath);
        if (EDIT_TOOLS.has(toolName)) {
          edits.push({ absPath, toolName, createdAt: obj.created_at || new Date(sess.mtimeMs).toISOString() });
        }
      }
    }
    const rec = { mtimeMs: stat.mtimeMs, size: stat.size, candidatePaths: [...new Set(candidatePaths)], edits };
    transcriptActivityCache.set(sess.filePath, rec);
    return rec;
  } catch {
    return { candidatePaths: [], edits: [] };
  }
}

/**
 * Scan recent transcripts for AI-edited files and candidate Git repositories.
 */
function scanRecentAiActivity(dataDir, maxSessions = 12) {
  const active = readActiveContext(dataDir);
  const transcripts = [];

  for (const brainRoot of BRAIN_DIRS) {
    if (!fs.existsSync(brainRoot)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const f = path.join(brainRoot, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(f)) continue;
      try {
        const stat = fs.statSync(f);
        transcripts.push({ id: ent.name, filePath: f, mtimeMs: stat.mtimeMs });
      } catch {}
    }
  }

  transcripts.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const recent = transcripts.slice(0, maxSessions);

  const aiEditedFiles = new Map(); // absPath -> { editCount, tools, sessionIds, lastEditedAt }
  const candidatePaths = new Set();
  const sessionCoChanges = []; // array of Set<absPath>

  if (active?.cwd) candidatePaths.add(active.cwd);
  for (const wp of active?.workspacePaths || []) candidatePaths.add(wp);

  for (const sess of recent) {
    const parsed = parseTranscriptActivity(sess);
    for (const cp of parsed.candidatePaths) candidatePaths.add(cp);
    const editedInThisSession = new Set();
    for (const ed of parsed.edits) {
      editedInThisSession.add(ed.absPath);
      let rec = aiEditedFiles.get(ed.absPath);
      if (!rec) {
        rec = { editCount: 0, tools: new Set(), sessionIds: new Set(), lastEditedAt: '' };
        aiEditedFiles.set(ed.absPath, rec);
      }
      rec.editCount++;
      rec.tools.add(ed.toolName);
      rec.sessionIds.add(sess.id);
      if (!rec.lastEditedAt || ed.createdAt > rec.lastEditedAt) {
        rec.lastEditedAt = ed.createdAt;
      }
    }
    if (editedInThisSession.size > 1) {
      sessionCoChanges.push(editedInThisSession);
    }
  }

  return { active, aiEditedFiles, candidatePaths, sessionCoChanges };
}

export function discoverRepos(dataDir) {
  const now = Date.now();
  if (now - discoverReposCache.at < 5_000 && discoverReposCache.key === dataDir && discoverReposCache.repos.length > 0) {
    return discoverReposCache.repos;
  }
  const { active, candidatePaths } = scanRecentAiActivity(dataDir, 15);
  const saved = loadSavedRepos(dataDir);
  const roots = new Map();
  const checkedDirs = new Set();

  const tryAdd = (p, source) => {
    const dirKey = path.dirname(p);
    if (checkedDirs.has(dirKey)) return;
    checkedDirs.add(dirKey);
    const root = findGitRootFromPath(p);
    if (!root) return;
    if (!roots.has(root)) {
      const branch = (runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim() || 'HEAD';
      const statusOut = runGit(root, ['status', '--porcelain=v1', '-uall']) || '';
      const dirtyCount = statusOut.split('\n').filter((l) => l.trim()).length;
      roots.set(root, {
        path: root,
        name: path.basename(root),
        branch,
        dirtyCount,
        source,
      });
    }
  };

  for (const wp of active?.workspacePaths || []) tryAdd(wp, 'active_workspace');
  if (active?.cwd) tryAdd(active.cwd, 'active_cwd');
  for (const s of saved) tryAdd(s, 'saved');
  for (const c of candidatePaths) tryAdd(c, 'recent_session');

  const repos = [...roots.values()].sort((a, b) => {
    if (a.source === 'active_workspace' && b.source !== 'active_workspace') return -1;
    if (b.source === 'active_workspace' && a.source !== 'active_workspace') return 1;
    return b.dirtyCount - a.dirtyCount;
  });
  discoverReposCache = { at: now, key: dataDir, repos };
  return repos;
}

function detectBaseBranch(repoRoot) {
  for (const cand of ['origin/main', 'main', 'origin/master', 'master', 'HEAD~5']) {
    const ok = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', cand]);
    if (ok && ok.trim()) return cand;
  }
  return 'HEAD~1';
}

function countFileLines(absPath) {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 512 * 1024) return 0;
    const buf = fs.readFileSync(absPath);
    // Detect binary via null byte
    if (buf.includes(0)) return -1;
    const str = buf.toString('utf8');
    if (!str) return 0;
    return str.split('\n').length;
  } catch {
    return 0;
  }
}

function parseNumstat(output) {
  const map = new Map();
  if (!output) return map;
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [addStr, delStr, ...rest] = parts;
    let relPath = rest.join('\t').trim();
    // Handle rename syntax: a/{old => new}/b
    if (relPath.includes(' => ')) {
      relPath = relPath.replace(/\{[^{}]* => ([^{}]*)\}/g, '$1').replace(/^.* => /, '');
    }
    const isBinary = addStr === '-' || delStr === '-';
    const additions = isBinary ? 0 : Number(addStr) || 0;
    const deletions = isBinary ? 0 : Number(delStr) || 0;
    const prev = map.get(relPath);
    if (prev) {
      prev.additions += additions;
      prev.deletions += deletions;
      prev.isBinary = prev.isBinary || isBinary;
    } else {
      map.set(relPath, { additions, deletions, isBinary });
    }
  }
  return map;
}

function parseNameStatus(output) {
  const map = new Map();
  if (!output) return map;
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const code = parts[0].trim();
    const relPath = parts[parts.length - 1].trim();
    map.set(relPath, code.charAt(0));
  }
  return map;
}

function computeRisk(file, allRelPathsSet) {
  let score = 0;
  const flags = [];
  const lower = file.relPath.toLowerCase();

  if (file.churn >= 250) {
    score += 45;
    flags.push('超大改动');
  } else if (file.churn >= 80) {
    score += 25;
    flags.push('较大改动');
  } else if (file.churn >= 25) {
    score += 10;
  }

  if (file.deletions >= 60 && file.deletions > file.additions) {
    score += 20;
    flags.push('删除较多');
  }

  if (
    /(^|\/)(config|schema|migration|migrations|proto|auth|security|middleware|router|routes|dockerfile|makefile)/i.test(lower) ||
    /\.(sql|proto|env|lock)$/i.test(lower) ||
    /(package\.json|go\.mod|pom\.xml|cargo\.toml)$/i.test(lower)
  ) {
    score += 25;
    flags.push('核心配置/接口');
  }

  if (file.status === 'D') {
    score += 15;
    flags.push('文件删除');
  }

  // Check if a non-test code file with meaningful churn lacks a companion test change
  const isCode = ['.go', '.ts', '.tsx', '.js', '.mjs', '.py', '.java', '.rs'].includes(file.ext);
  const isTest = /(test|spec|_test\.)/i.test(lower);
  if (isCode && !isTest && file.churn >= 35) {
    const base = path.basename(file.relPath, file.ext).toLowerCase();
    const hasCompanionTest = [...allRelPathsSet].some(
      (p) => p !== file.relPath && /(test|spec)/i.test(p) && p.toLowerCase().includes(base)
    );
    if (!hasCompanionTest) {
      score += 15;
      flags.push('未同步单测');
    }
  }

  if (file.touchedByAi) {
    score += 5;
  }

  return {
    riskScore: Math.min(100, score),
    riskLevel: score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low',
    riskFlags: flags,
  };
}

function moduleOf(relPath) {
  const dir = path.dirname(relPath);
  if (!dir || dir === '.') return '(root)';
  const parts = dir.split('/').filter(Boolean);
  return parts.length <= 2 ? parts.join('/') : parts.slice(0, 2).join('/');
}

/**
 * Extract lightweight static import/dependency targets from source files.
 */
function extractImports(absPath, ext) {
  if (!TEXT_EXTS.has(ext)) return [];
  let text = '';
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 128 * 1024) return [];
    text = fs.readFileSync(absPath, 'utf8').slice(0, 32768);
  } catch {
    return [];
  }

  const imports = new Set();
  if (['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'].includes(ext)) {
    const re = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const target = m[1] || m[2];
      if (target) imports.add(target);
    }
  } else if (ext === '.go') {
    const singleRe = /^\s*import\s+(?:[a-zA-Z0-9_.]+\s+)?"([^"]+)"/gm;
    let m;
    while ((m = singleRe.exec(text)) !== null) imports.add(m[1]);
    const blockRe = /import\s*\(([\s\S]*?)\)/g;
    while ((m = blockRe.exec(text)) !== null) {
      const lineRe = /"([^"]+)"/g;
      let lm;
      while ((lm = lineRe.exec(m[1])) !== null) imports.add(lm[1]);
    }
  } else if (ext === '.py') {
    const re = /^\s*(?:from\s+([a-zA-Z0-9_.]+)\s+import|import\s+([a-zA-Z0-9_.]+))/gm;
    let m;
    while ((m = re.exec(text)) !== null) {
      const target = m[1] || m[2];
      if (target) imports.add(target);
    }
  } else if (ext === '.java' || ext === '.kt') {
    const re = /^\s*import\s+(?:static\s+)?([a-zA-Z0-9_.]+)\s*;?/gm;
    let m;
    while ((m = re.exec(text)) !== null) imports.add(m[1]);
  }

  return [...imports];
}

function buildImpactGraph(repoRoot, files, sessionCoChanges) {
  // Group changed files into modules
  const modMap = new Map();
  for (const f of files) {
    let m = modMap.get(f.module);
    if (!m) {
      m = {
        id: f.module,
        label: f.module,
        fileCount: 0,
        additions: 0,
        deletions: 0,
        churn: 0,
        aiFileCount: 0,
        maxRisk: 0,
        files: [],
      };
      modMap.set(f.module, m);
    }
    m.fileCount++;
    m.additions += f.additions;
    m.deletions += f.deletions;
    m.churn += f.churn;
    if (f.touchedByAi) m.aiFileCount++;
    if (f.riskScore > m.maxRisk) m.maxRisk = f.riskScore;
    m.files.push(f.relPath);
  }

  const modules = [...modMap.values()].sort((a, b) => b.churn - a.churn);
  const maxModChurn = Math.max(...modules.map((m) => m.churn), 1);
  for (const m of modules) {
    m.heat = Number((m.churn / maxModChurn).toFixed(2));
  }

  // Build module-level dependency graph (top 14 changed modules + up to 6 external impacted modules)
  const topModules = modules.slice(0, 14);
  const topModSet = new Set(topModules.map((m) => m.id));
  const edgeMap = new Map(); // "src->dst" -> { from, to, type, weight }
  const externalTargets = new Map(); // targetLabel -> hitCount

  const addEdge = (from, to, type) => {
    if (!from || !to || from === to) return;
    const key = `${from}=>${to}:${type}`;
    const existing = edgeMap.get(key);
    if (existing) existing.weight++;
    else edgeMap.set(key, { from, to, type, weight: 1 });
  };

  // Resolve imports for changed files
  for (const f of files.slice(0, 80)) {
    if (!topModSet.has(f.module)) continue;
    const rawImports = extractImports(f.absPath, f.ext);
    for (const imp of rawImports) {
      if (imp.startsWith('.')) {
        const resolved = path.normalize(path.join(path.dirname(f.relPath), imp));
        const targetMod = moduleOf(resolved);
        if (topModSet.has(targetMod)) {
          addEdge(f.module, targetMod, 'import');
        } else if (targetMod && targetMod !== '(root)') {
          externalTargets.set(targetMod, (externalTargets.get(targetMod) || 0) + 1);
          addEdge(f.module, `ext:${targetMod}`, 'external_ref');
        }
      } else {
        // Match against any changed module path suffix (works great for Go / Java / Python internal imports!)
        const normalizedImp = imp.replace(/\./g, '/');
        let matched = false;
        for (const modId of topModSet) {
          if (modId !== '(root)' && modId !== f.module && normalizedImp.includes(modId)) {
            addEdge(f.module, modId, 'import');
            matched = true;
            break;
          }
        }
        // Track notable internal-looking package imports (contain slash, not node: builtins)
        if (!matched && imp.includes('/') && !imp.startsWith('node:')) {
          const segs = imp.split('/').filter(Boolean);
          const shortPkg = segs.length >= 2 ? segs.slice(-2).join('/') : segs[0];
          externalTargets.set(shortPkg, (externalTargets.get(shortPkg) || 0) + 1);
        }
      }
    }
  }

  // Add AI co-change edges between changed modules
  if (repoRoot) {
    for (const coSet of sessionCoChanges) {
      const modsInSession = new Set();
      for (const absPath of coSet) {
        if (absPath.startsWith(repoRoot + path.sep)) {
          const rel = path.relative(repoRoot, absPath);
          const m = moduleOf(rel);
          if (topModSet.has(m)) modsInSession.add(m);
        }
      }
      const arr = [...modsInSession];
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          addEdge(arr[i], arr[j], 'co_change');
        }
      }
    }
  }

  // Pick top 5 external referenced modules that have edges
  const topExt = [...externalTargets.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name]) => `ext:${name}`);
  const allowedNodes = new Set([...topModSet, ...topExt]);

  const nodes = [
    ...topModules.map((m) => ({
      id: m.id,
      label: m.label,
      kind: 'changed',
      fileCount: m.fileCount,
      churn: m.churn,
      heat: m.heat,
      aiFileCount: m.aiFileCount,
      maxRisk: m.maxRisk,
    })),
    ...topExt
      .filter((extId) => [...edgeMap.values()].some((e) => e.to === extId))
      .map((extId) => ({
        id: extId,
        label: extId.slice(4),
        kind: 'external',
        fileCount: 0,
        churn: 0,
        heat: 0,
        aiFileCount: 0,
        maxRisk: 0,
      })),
  ];

  const finalNodeIds = new Set(nodes.map((n) => n.id));
  const edges = [...edgeMap.values()].filter((e) => finalNodeIds.has(e.from) && finalNodeIds.has(e.to));

  return { modules, graph: { nodes, edges } };
}

export function analyzeChanges(dataDir, options = {}) {
  const scope = ['working', 'staged', 'last_commit', 'branch', 'session'].includes(options.scope)
    ? options.scope
    : 'working';

  const repos = discoverRepos(dataDir);
  const { active, aiEditedFiles, sessionCoChanges } = scanRecentAiActivity(dataDir, 15);

  let repoRoot = null;
  if (options.repoPath && String(options.repoPath).trim()) {
    const req = String(options.repoPath).trim();
    repoRoot = findGitRootFromPath(req) || (fs.existsSync(req) ? path.resolve(req) : null);
  }
  if (!repoRoot && repos.length > 0) {
    repoRoot = repos[0].path;
  }

  let isGitRepo = false;
  let branch = '';
  let commitSummary = '';
  let baseRef = '';
  const rawFiles = [];

  if (repoRoot && fs.existsSync(path.join(repoRoot, '.git'))) {
    isGitRepo = true;
    branch = (runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim() || 'HEAD';
  }

  if (scope === 'session') {
    // Show AI-edited files across active/recent session (scoped to repoRoot if Git repo, else all recent AI edits)
    const numstatMap = isGitRepo ? parseNumstat(runGit(repoRoot, ['diff', '--numstat', 'HEAD'])) : new Map();
    const statusMap = isGitRepo ? parseNameStatus(runGit(repoRoot, ['diff', '--name-status', 'HEAD'])) : new Map();

    for (const [absPath, info] of aiEditedFiles.entries()) {
      if (repoRoot && isGitRepo && !absPath.startsWith(repoRoot + path.sep)) continue;
      const relPath = repoRoot ? path.relative(repoRoot, absPath) : absPath;
      const ns = numstatMap.get(relPath);
      const exists = fs.existsSync(absPath);
      const lines = !ns && exists ? countFileLines(absPath) : 0;
      const additions = ns ? ns.additions : lines > 0 ? lines : 0;
      const deletions = ns ? ns.deletions : 0;
      rawFiles.push({
        relPath,
        absPath,
        status: statusMap.get(relPath) || (exists ? 'M' : 'D'),
        additions,
        deletions,
        isBinary: ns ? ns.isBinary : lines === -1,
        aiEditCount: info.editCount,
        aiLastEditedAt: info.lastEditedAt,
      });
    }
    // If scoped to repoRoot yielded 0, include all recent AI-edited files regardless of repo
    if (rawFiles.length === 0) {
      for (const [absPath, info] of aiEditedFiles.entries()) {
        const exists = fs.existsSync(absPath);
        const lines = exists ? countFileLines(absPath) : 0;
        const shortRel = absPath.startsWith(os.homedir() + path.sep)
          ? '~/' + path.relative(os.homedir(), absPath)
          : absPath;
        rawFiles.push({
          relPath: shortRel,
          absPath,
          status: exists ? 'M' : 'D',
          additions: lines > 0 ? lines : 0,
          deletions: 0,
          isBinary: lines === -1,
          aiEditCount: info.editCount,
          aiLastEditedAt: info.lastEditedAt,
        });
      }
    }
  } else if (isGitRepo) {
    let numstatMap = new Map();
    let statusMap = new Map();

    if (scope === 'working') {
      const hasHead = Boolean(runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD']));
      numstatMap = parseNumstat(runGit(repoRoot, hasHead ? ['diff', '--numstat', 'HEAD'] : ['diff', '--numstat']));
      statusMap = parseNameStatus(runGit(repoRoot, hasHead ? ['diff', '--name-status', 'HEAD'] : ['diff', '--name-status']));

      // Also include untracked files (expanding untracked directories via -uall)
      const porcelain = runGit(repoRoot, ['status', '--porcelain=v1', '-uall']) || '';
      for (const line of porcelain.split('\n').slice(0, 300)) {
        if (!line.trim()) continue;
        const xy = line.slice(0, 2);
        let rel = line.slice(3).trim();
        if (rel.startsWith('"') && rel.endsWith('"')) {
          try { rel = JSON.parse(rel); } catch {}
        }
        if (xy === '??') {
          const absPath = path.join(repoRoot, rel);
          if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
            const lines = countFileLines(absPath);
            statusMap.set(rel, 'A');
            numstatMap.set(rel, {
              additions: lines > 0 ? lines : 0,
              deletions: 0,
              isBinary: lines === -1,
              untracked: true,
            });
          }
        } else if (!statusMap.has(rel)) {
          statusMap.set(rel, xy.trim().charAt(0) || 'M');
        }
      }
    } else if (scope === 'staged') {
      numstatMap = parseNumstat(runGit(repoRoot, ['diff', '--cached', '--numstat']));
      statusMap = parseNameStatus(runGit(repoRoot, ['diff', '--cached', '--name-status']));
    } else if (scope === 'last_commit') {
      commitSummary = (runGit(repoRoot, ['log', '-1', '--pretty=format:%h %s (%cr)']) || '').trim();
      numstatMap = parseNumstat(runGit(repoRoot, ['show', '--numstat', '--format=', 'HEAD']));
      statusMap = parseNameStatus(runGit(repoRoot, ['show', '--name-status', '--format=', 'HEAD']));
    } else if (scope === 'branch') {
      baseRef = detectBaseBranch(repoRoot);
      numstatMap = parseNumstat(runGit(repoRoot, ['diff', '--numstat', `${baseRef}...HEAD`]));
      statusMap = parseNameStatus(runGit(repoRoot, ['diff', '--name-status', `${baseRef}...HEAD`]));
    }

    const allKeys = new Set([...statusMap.keys(), ...numstatMap.keys()]);
    for (const relPath of allKeys) {
      const absPath = path.join(repoRoot, relPath);
      const ns = numstatMap.get(relPath) || { additions: 0, deletions: 0, isBinary: false };
      const aiInfo = aiEditedFiles.get(absPath);
      rawFiles.push({
        relPath,
        absPath,
        status: statusMap.get(relPath) || 'M',
        additions: ns.additions,
        deletions: ns.deletions,
        isBinary: Boolean(ns.isBinary),
        untracked: Boolean(ns.untracked),
        aiEditCount: aiInfo ? aiInfo.editCount : 0,
        aiLastEditedAt: aiInfo ? aiInfo.lastEditedAt : '',
      });
    }
  }

  // Enrich files with module, ext, churn, risk
  const allRelSet = new Set(rawFiles.map((f) => f.relPath));
  const files = rawFiles
    .map((f) => {
      const ext = path.extname(f.relPath).toLowerCase();
      const churn = f.additions + f.deletions;
      const base = {
        ...f,
        name: path.basename(f.relPath),
        module: moduleOf(f.relPath),
        ext,
        churn,
        touchedByAi: f.aiEditCount > 0,
      };
      const risk = computeRisk(base, allRelSet);
      return { ...base, ...risk };
    })
    .sort((a, b) => b.riskScore - a.riskScore || b.churn - a.churn);

  const totalAdditions = files.reduce((a, f) => a + f.additions, 0);
  const totalDeletions = files.reduce((a, f) => a + f.deletions, 0);
  const aiFilesCount = files.filter((f) => f.touchedByAi).length;
  const highRiskCount = files.filter((f) => f.riskLevel === 'high').length;

  const { modules, graph } = buildImpactGraph(repoRoot, files, sessionCoChanges);

  return {
    ok: true,
    scope,
    repoRoot: repoRoot || '',
    repoName: repoRoot ? path.basename(repoRoot) : '无 Git 仓库（展示 AI 会话文件）',
    isGitRepo,
    branch,
    baseRef,
    commitSummary,
    activeConversationId: active?.conversationId || '',
    repos,
    summary: {
      totalFiles: files.length,
      totalModules: modules.length,
      totalAdditions,
      totalDeletions,
      totalChurn: totalAdditions + totalDeletions,
      aiFilesCount,
      highRiskCount,
    },
    modules,
    files: files.slice(0, 120),
    graph,
  };
}

export function getFileDiff(repoRoot, relPath, scope = 'working') {
  if (!relPath) return { ok: false, error: 'Missing relPath' };

  const absPath = repoRoot && !relPath.startsWith('/') && !relPath.startsWith('~/')
    ? path.join(repoRoot, relPath)
    : relPath.startsWith('~/')
    ? path.join(os.homedir(), relPath.slice(2))
    : relPath;

  const isGit = Boolean(repoRoot && fs.existsSync(path.join(repoRoot, '.git')));
  let diffText = '';

  if (isGit && !relPath.startsWith('~/')) {
    if (scope === 'staged') {
      diffText = runGit(repoRoot, ['diff', '--cached', '--unified=3', '--', relPath]) || '';
    } else if (scope === 'last_commit') {
      diffText = runGit(repoRoot, ['show', '--unified=3', '--format=', 'HEAD', '--', relPath]) || '';
    } else if (scope === 'branch') {
      const baseRef = detectBaseBranch(repoRoot);
      diffText = runGit(repoRoot, ['diff', '--unified=3', `${baseRef}...HEAD`, '--', relPath]) || '';
    } else {
      const hasHead = Boolean(runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD']));
      diffText = runGit(repoRoot, hasHead ? ['diff', '--unified=3', 'HEAD', '--', relPath] : ['diff', '--unified=3', '--', relPath]) || '';
    }
  }

  // Fallback for untracked / new / non-git files: show file content prefixed with '+'
  if (!diffText.trim() && fs.existsSync(absPath)) {
    try {
      const stat = fs.statSync(absPath);
      if (stat.isFile() && stat.size <= 256 * 1024) {
        const content = fs.readFileSync(absPath, 'utf8');
        const lines = content.split('\n').slice(0, 220);
        diffText = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => `+${l}`).join('\n');
      }
    } catch {}
  }

  if (!diffText.trim()) {
    diffText = '(无文本 Diff，可能是二进制文件或该文件在当前对比范围下无差异)';
  }

  const maxChars = 14000;
  const truncated = diffText.length > maxChars;
  if (truncated) {
    diffText = diffText.slice(0, maxChars) + `\n\n… (Diff 过长已截断，原长 ${diffText.length} 字符)`;
  }

  return {
    ok: true,
    relPath,
    absPath,
    scope,
    truncated,
    diff: diffText,
  };
}

export function buildReviewPacket(repoRoot, relPaths, scope = 'working', instruction = '') {
  const list = Array.isArray(relPaths) ? relPaths.slice(0, 10) : [];
  const header = [
    `### Change Radar 代码复核上下文`,
    `- 仓库: \`${repoRoot || '(非 Git 目录)'}\` · 对比范围: \`${scope}\` · 选中文件: ${list.length} 个`,
    instruction ? `- 复核重点: ${instruction}` : '',
    '',
  ].filter(Boolean);

  const sections = [];
  for (const rel of list) {
    const d = getFileDiff(repoRoot, rel, scope);
    const body = d.diff.length > 4500 ? d.diff.slice(0, 4500) + '\n…(已截断)' : d.diff;
    sections.push(`#### \`${rel}\`\n\`\`\`diff\n${body}\n\`\`\``);
  }

  return {
    ok: true,
    fileCount: list.length,
    markdown: [...header, ...sections].join('\n\n'),
  };
}
