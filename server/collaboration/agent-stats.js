import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wrapCmdBin } from '../win-spawn.js';
import { withAgentEnv } from '../agent-env.js';

const MULT = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };

// 应用根（dev 为仓库根，绿色包为包根）：包内 opencode/、env/ 等约定位置从这里找
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIN_EXTS = ['.exe', '.cmd', '.bat', '.ps1'];

function stripAnsi(s) { return String(s).replace(/\x1b\[[0-9;]*m/g, ''); }

function baseName(cmd) {
  return path.basename(String(cmd || '')).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

// 改名的 opencode（如 nga）与 opencode 是同一个 CLI：解析可执行文件时视为等价、互为回退，
// DEVFLOW_OPENCODE 覆盖与包内 opencode/、env/ 查找对它们一视同仁。
const OPENCODE_EQUIVALENTS = ['opencode', 'nga'];
// Claude 系 CLI：claudecode/codeagentcli 是项目内惯用别名，npm 包的命令名是 claude；
// 解析可执行文件时互为回退（保留原写法作为首选，便于改名/自定义）。
const CLAUDE_EQUIVALENTS = ['claudecode', 'codeagentcli', 'claude'];

// 待查找的命令名：自身在前，同族等价名在后（保留原写法作为首选）
function binCandidates(name) {
  const base = baseName(name);
  const group = OPENCODE_EQUIVALENTS.includes(base) ? OPENCODE_EQUIVALENTS
    : (CLAUDE_EQUIVALENTS.includes(base) ? CLAUDE_EQUIVALENTS : null);
  if (!group) return [name];
  return [name, ...group.filter((n) => n !== base)];
}

// 在给定目录里找可执行文件（Windows 无扩展名时补 PATHEXT 常见后缀）
function findIn(cmd, dirs, exists) {
  const exts = process.platform === 'win32' && !path.extname(cmd) ? WIN_EXTS : [''];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      if (exists(p)) return p;
    }
  }
  return '';
}

// 解析 agent 可执行文件：显式配置(DEVFLOW_OPENCODE) → 本身是路径 → PATH → 包内 opencode/、env/
// opencode 与其改名等价物（如 nga）走同一条链、互为回退；都找不到时原样返回 cmd，
// 交给 execFile 报 ENOENT（保持旧行为）
export function resolveAgentBin(cmd, { env = process.env, exists = fs.existsSync, appRoot = APP_ROOT } = {}) {
  const name = String(cmd || '').trim();
  if (!name) return name;
  const candidates = binCandidates(name);
  if (candidates.some((c) => baseName(c) === 'opencode')) {
    const override = String(env.DEVFLOW_OPENCODE || '').trim();
    if (override && exists(override)) return override;
  }
  if (name.includes('/') || name.includes('\\')) return name;
  const pathDirs = String(env.PATH || '').split(path.delimiter);
  for (const c of candidates) {
    const fromPath = findIn(c, pathDirs, exists);
    if (fromPath) return fromPath;
  }
  const bundledDirs = [path.join(appRoot, 'opencode'), path.join(appRoot, 'env'), path.join(appRoot, 'soft')];
  for (const c of candidates) {
    const bundled = findIn(c, bundledDirs, exists);
    if (bundled) return bundled;
  }
  return name;
}

// 把解析到的 agent 目录插到 PATH 最前，让本机采集与 pty 终端命中同一份；返回命中的可执行路径
// 解析 stats 命令的执行目录：在当前项目路径（或其子目录）里找 .git（目录或 worktree 文件），
// 命中则用该 git 根目录；找不到回退 home。目的：`nga stats` / `opencode stats` 在项目 git 目录下执行才能报出项目级统计。
export function resolveStatsCwd({ startDir = process.cwd(), home = os.homedir(), exists = fs.existsSync, readdir = fs.readdirSync } = {}) {
  const start = path.resolve(String(startDir || '') || process.cwd());
  if (exists(path.join(start, '.git'))) return start;
  return findGitUnder(start, 0, exists, readdir) || home;
}

// 深度优先向下搜索：最多 2 层子目录，返回第一个含 .git 的目录（跳过隐藏目录与 node_modules）
function findGitUnder(dir, depth, exists, readdir) {
  if (depth >= 2) return '';
  let entries;
  try { entries = readdir(dir, { withFileTypes: true }); } catch { return ''; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const sub = path.join(dir, e.name);
    if (exists(path.join(sub, '.git'))) return sub;
    const found = findGitUnder(sub, depth + 1, exists, readdir);
    if (found) return found;
  }
  return '';
}

export function ensureAgentOnPath(cmd, { env = process.env, exists = fs.existsSync, appRoot = APP_ROOT } = {}) {
  const bin = resolveAgentBin(cmd, { env, exists, appRoot });
  if (!bin || !path.isAbsolute(bin)) return '';
  const dir = path.dirname(bin);
  const parts = String(env.PATH || '').split(path.delimiter);
  if (!parts.some((p) => p && path.resolve(p).toLowerCase() === path.resolve(dir).toLowerCase())) {
    env.PATH = dir + path.delimiter + (env.PATH || '');
  }
  return bin;
}

// 解析用量采集命令模板：`<cmd> <args...>`，`{days}` 替换为天数；首段作为可执行文件解析。
// 返回 { bin, args }；模板为空返回 null（调用方回退旧行为 `<cmd> stats --days N`）。
export function parseStatsCmd(template, days, { env = process.env, exists = fs.existsSync, appRoot = APP_ROOT } = {}) {
  const text = String(template == null ? '' : template).trim();
  if (!text) return null;
  const tokens = text.replace(/\{days\}/g, String(days)).split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  return { bin: resolveAgentBin(tokens[0], { env, exists, appRoot }), args: tokens.slice(1) };
}

// —— Claude 系（claudecode / codeagentcli）：不走 CLI，直接解析本机会话日志 ——
// 参考 claude 的统计方式：会话日志在 ~/.claude/projects/<cwd转义>/<uuid>.jsonl，每行一条消息事件，
// 助手消息带 message.usage.{input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens}。
const CLAUDE_CMDS = new Set(['claude', 'claudecode', 'codeagentcli']);

export function isClaudeFamily(cmd) {
  return CLAUDE_CMDS.has(baseName(cmd));
}

// —— Pi：不走 CLI，解析 ~/.pi/agent/sessions/<cwd>/<timestamp>_<id>.jsonl ——
// 会话每行一个 JSON；message 条目里的 message.usage / usage 条目 / compaction 等都可能带用量。
export function isPiFamily(cmd) {
  return baseName(cmd) === 'pi';
}

function piAgentDir({ home = os.homedir(), env = process.env } = {}) {
  return String(env.PI_CODING_AGENT_DIR || '').trim() || path.join(home, '.pi', 'agent');
}

export function collectPiStats({ days = 60, home = os.homedir(), now = Date.now(), files = fs, env = process.env, agentDir = null } = {}) {
  const root = path.join(agentDir || piAgentDir({ home, env }), 'sessions');
  const cutoff = days > 0 ? now - days * 24 * 3600 * 1000 : 0;
  const jsonl = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries;
    try { entries = files.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (e.isFile?.() && e.name.endsWith('.jsonl')) jsonl.push(p);
    }
  };
  walk(root);

  const byModel = {};
  let sessions = 0, messages = 0, input = 0, output = 0, cacheRead = 0, cacheWrite = 0, totalCost = 0;
  let hasCost = false;
  const addUsage = (usage, model) => {
    if (!usage || typeof usage !== 'object') return;
    const i = Number(usage.input) || 0;
    const o = Number(usage.output) || 0;
    input += i; output += o;
    cacheRead += Number(usage.cacheRead) || 0;
    cacheWrite += Number(usage.cacheWrite) || 0;
    const costRaw = usage.cost && typeof usage.cost === 'object' ? usage.cost.total : undefined;
    const cost = Number(costRaw);
    if (Number.isFinite(cost)) { totalCost += cost; hasCost = true; }
    const name = model || 'unknown';
    const m = byModel[name] || (byModel[name] = { input: 0, output: 0 });
    m.input += i; m.output += o;
  };
  for (const file of jsonl) {
    let st;
    try { st = files.statSync(file); } catch { continue; }
    if (cutoff && Number(st.mtimeMs) < cutoff) continue;
    sessions += 1;
    let text;
    try { text = files.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of String(text).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      let obj;
      try { obj = JSON.parse(t); } catch { continue; }
      if (obj.type === 'message') {
        const msg = obj.message || {};
        if (msg.role !== 'system') messages += 1;
        addUsage(msg.usage, msg.model || msg.responseModel || obj.model);
      } else {
        addUsage(obj.usage, obj.model);
      }
    }
  }
  return {
    sessions, messages, input, output, cacheRead, cacheWrite,
    totalCost: hasCost ? totalCost : null,
    byModel, days, collectedAt: now, source: 'pi-files',
  };
}

// —— Codex：不走 CLI，解析 ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl 的 token_usage_record ——
export function isCodexFamily(cmd) {
  return baseName(cmd) === 'codex';
}

function codexHome({ home = os.homedir(), env = process.env } = {}) {
  return String(env.CODEX_HOME || '').trim() || path.join(home, '.codex');
}

export function collectCodexStats({ days = 60, home = os.homedir(), now = Date.now(), files = fs, env = process.env } = {}) {
  const root = path.join(codexHome({ home, env }), 'sessions');
  const cutoff = days > 0 ? now - days * 24 * 3600 * 1000 : 0;
  const jsonl = [];
  const walk = (dir, depth = 0) => {
    if (depth > 6) return;
    let entries;
    try { entries = files.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (e.isFile?.() && e.name.endsWith('.jsonl')) jsonl.push(p);
    }
  };
  walk(root);

  const byModel = {};
  let sessions = 0, messages = 0, input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
  for (const file of jsonl) {
    let st;
    try { st = files.statSync(file); } catch { continue; }
    if (cutoff && Number(st.mtimeMs) < cutoff) continue;
    sessions += 1;
    let text;
    try { text = files.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of String(text).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      let obj;
      try { obj = JSON.parse(t); } catch { continue; }
      const payload = obj && obj.payload ? obj.payload : {};
      if (obj.type === 'event_msg' && payload.type === 'item_completed') {
        const kind = payload.item && payload.item.type;
        if (kind === 'UserMessage' || kind === 'AgentMessage') messages += 1;
      }
      if (obj.type !== 'token_usage_record') continue;
      const usage = payload.usage || {};
      const i = Number(usage.input_tokens) || 0;
      const o = Number(usage.output_tokens) || 0;
      input += i; output += o;
      cacheRead += Number(usage.cached_input_tokens) || 0;
      cacheWrite += Number(usage.cache_write_input_tokens) || 0;
      const model = payload.model || 'unknown';
      const m = byModel[model] || (byModel[model] = { input: 0, output: 0 });
      m.input += i; m.output += o;
    }
  }
  return { sessions, messages, input, output, cacheRead, cacheWrite, totalCost: null, byModel, days, collectedAt: now, source: 'codex-files' };
}

export function collectClaudeStats({ days = 60, home = os.homedir(), now = Date.now(), files = fs } = {}) {
  const root = path.join(home, '.claude', 'projects');
  const cutoff = days > 0 ? now - days * 24 * 3600 * 1000 : 0;
  // 递归收集所有 *.jsonl（跳过子 agent 会话 agent-*）
  const jsonl = [];
  const walk = (dir, depth = 0) => {
    if (depth > 6) return;
    let entries;
    try { entries = files.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (!e.isFile?.() || !e.name.endsWith('.jsonl')) continue;
      if (e.name.includes('agent-')) continue;
      jsonl.push(p);
    }
  };
  walk(root);

  const byModel = {};
  let sessions = 0, messages = 0, input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
  for (const file of jsonl) {
    let st;
    try { st = files.statSync(file); } catch { continue; }
    if (cutoff && Number(st.mtimeMs) < cutoff) continue;
    sessions += 1;   // 每个 jsonl = 一个 session
    let text;
    try { text = files.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of String(text).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      let obj;
      try { obj = JSON.parse(t); } catch { continue; }
      messages += 1;   // 每行一条 message 事件（user/assistant/tool_use/tool_result）
      if (obj.type !== 'assistant') continue;
      const usage = obj.usage || (obj.message && obj.message.usage);
      if (!usage) continue;
      const i = Number(usage.input_tokens) || 0;
      const o = Number(usage.output_tokens) || 0;
      input += i; output += o;
      cacheRead += Number(usage.cache_read_input_tokens) || 0;
      cacheWrite += Number(usage.cache_creation_input_tokens) || 0;
      const model = obj.model || (obj.message && obj.message.model) || 'unknown';
      const m = byModel[model] || (byModel[model] = { input: 0, output: 0 });
      m.input += i; m.output += o;
    }
  }
  return { sessions, messages, input, output, cacheRead, cacheWrite, totalCost: null, byModel, days, collectedAt: now, source: 'claude-files' };
}

export function parseNum(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/[$,\s]/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)([KMBT])?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = m[2] ? m[2].toUpperCase() : null;
  return u ? Math.round(n * MULT[u]) : n;
}

export function parseStats(text) {
  const t = stripAnsi(text || '');
  const grab = (label) => {
    const re = new RegExp(label + '\\s+\\$?([\\d.,]+\\s*[KMBT]?)', 'gi');
    let m;
    let last = null;
    while ((m = re.exec(t)) !== null) last = m[1];
    return last == null ? null : parseNum(last);
  };
  return {
    sessions: grab('Sessions'),
    messages: grab('Messages'),
    days: grab('Days'),
    totalCost: grab('Total Cost'),
    input: grab('Input'),
    output: grab('Output'),
    cacheRead: grab('Cache Read'),
    cacheWrite: grab('Cache Write'),
  };
}

// 读采集结果文件：不存在或读失败返回 exists:false（不抛错）
export function readStatsFile(statsFile, { fsImpl = fs } = {}) {
  const empty = { exists: false, raw: '', mtimeMs: null, parsed: parseStats('') };
  if (!statsFile) return empty;
  try {
    const raw = fsImpl.readFileSync(statsFile, 'utf8');
    const mtimeMs = fsImpl.statSync(statsFile).mtimeMs;
    return { exists: true, raw, mtimeMs, parsed: parseStats(raw) };
  } catch {
    return empty;
  }
}

const refreshLocks = new Set();

// 后台刷新采集文件：不等待、不超时；stdout+stderr 写 <statsFile>.tmp，子进程 close 后原子改名。
// 同一 statsFile 已有刷新在跑时跳过（返回 started:false）。输出为空时不覆盖旧文件。
export function refreshStatsOutput({
  cmd = 'opencode', statsCmd = '', days = 60, env = process.env,
  cwd = null, resolveCwd = resolveStatsCwd, startDir = undefined, home = os.homedir(),
  statsFile = null, spawnFn = spawn, fsImpl = fs, lock = refreshLocks, onDone = null,
} = {}) {
  if (!statsFile) return { started: false, reason: 'no-file' };
  if (lock.has(statsFile)) return { started: false, reason: 'busy' };
  const spec = parseStatsCmd(statsCmd, days, { env })
    || { bin: resolveAgentBin(cmd, { env }), args: ['stats', '--days', String(days)] };
  const { bin, args } = wrapCmdBin(spec.bin, spec.args);
  const runCwd = cwd || resolveCwd({ startDir, home });
  const tmp = `${statsFile}.tmp`;
  let fd;
  try {
    fsImpl.mkdirSync(path.dirname(statsFile), { recursive: true });
    fd = fsImpl.openSync(tmp, 'w');
  } catch (e) {
    return { started: false, reason: 'open-failed', error: String((e && e.message) || e) };
  }
  let child;
  try {
    child = spawnFn(bin, args, { cwd: runCwd, windowsHide: true, env: withAgentEnv(env), stdio: ['ignore', fd, fd] });
  } catch (e) {
    try { fsImpl.closeSync(fd); } catch { /* ignore */ }
    return { started: false, reason: 'spawn-failed', error: String((e && e.message) || e) };
  }
  try { fsImpl.closeSync(fd); } catch { /* ignore */ }
  lock.add(statsFile);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    lock.delete(statsFile);
    let raw = '';
    try { raw = fsImpl.readFileSync(tmp, 'utf8'); } catch { raw = ''; }
    try {
      if (raw.trim()) fsImpl.renameSync(tmp, statsFile);
      else fsImpl.unlinkSync(tmp);
    } catch { /* ignore */ }
    try { onDone?.({ statsFile, ok: !!raw.trim() }); } catch { /* ignore */ }
  };
  if (typeof child.on === 'function') {
    child.on('close', finish);
    child.on('error', finish);
  } else {
    finish();
  }
  return { started: true, pid: child.pid, tmp };
}

// 把采集原文持久化到 statsFile（有输出才覆盖写，无输出保留上次内容），并回读文件内容与最后修改时间。
// 目的：`opencode stats` / `nga stats` 偶发非零退出或输出为空时，仍能从文件里拿到上次的数据，
// 且界面可展示「上次结果时间」（文件 mtime）。
function persistStatsOutput(statsFile, text) {
  if (!statsFile) return { raw: String(text || ''), mtimeMs: null };
  const out = String(text || '');
  try {
    fs.mkdirSync(path.dirname(statsFile), { recursive: true });
    if (out.trim()) fs.writeFileSync(statsFile, out, 'utf8');
    const raw = fs.readFileSync(statsFile, 'utf8');
    return { raw, mtimeMs: fs.statSync(statsFile).mtimeMs };
  } catch {
    return { raw: out.trim() ? out : '', mtimeMs: 0 };
  }
}

// 诊断用探针：只跑一次统计命令，把「命令行 + 原始输出 + 解析结果 + 错误」原样返回。
// 刻意不走重试、不落库，也不并入 collectAgentStats —— 以免 raw 混进上报体。
export function probeAgentStats({
  cmd = 'opencode', statsCmd = '', days = 60, timeoutMs = 20000, env = process.env, execFileFn = execFile,
  cwd = null, resolveCwd = resolveStatsCwd,   // 默认在 git 根目录执行（无 git 回退用户主目录）
  startDir = undefined,                       // 起始目录：从用户选中目录向上找 .git；空则交给 resolveStatsCwd 默认（process.cwd()）
  home = os.homedir(),
  statsFile = null,                           // 采集原文落盘路径（如 <数据目录>/cache/collaboration/stats.txt）
} = {}) {
  // Claude / Pi：直接解析本机会话日志，不启 CLI
  if (isClaudeFamily(cmd) && !String(statsCmd || '').trim()) {
    const m = collectClaudeStats({ days, home });
    return Promise.resolve({
      agent: cmd, days, cmdline: 'scan ~/.claude/projects/*/*.jsonl',
      ok: true, error: '', code: null,
      raw: `sessions=${m.sessions} messages=${m.messages} input=${m.input} output=${m.output}`,
      stderr: '', parsed: m, bin: '', args: [], durationMs: 0, collectedAt: m.collectedAt,
    });
  }
  if (isPiFamily(cmd) && !String(statsCmd || '').trim()) {
    const m = collectPiStats({ days, home });
    return Promise.resolve({
      agent: cmd, days, cmdline: 'scan ~/.pi/agent/sessions/*/*.jsonl',
      ok: true, error: '', code: null,
      raw: `sessions=${m.sessions} messages=${m.messages} input=${m.input} output=${m.output}`,
      stderr: '', parsed: m, bin: '', args: [], durationMs: 0, collectedAt: m.collectedAt,
    });
  }
  if (isCodexFamily(cmd) && !String(statsCmd || '').trim()) {
    const m = collectCodexStats({ days, home });
    return Promise.resolve({
      agent: cmd, days, cmdline: 'scan ~/.codex/sessions/*/*/*.jsonl',
      ok: true, error: '', code: null,
      raw: `sessions=${m.sessions} messages=${m.messages} input=${m.input} output=${m.output}`,
      stderr: '', parsed: m, bin: '', args: [], durationMs: 0, collectedAt: m.collectedAt,
    });
  }
  const spec = parseStatsCmd(statsCmd, days, { env })
    || { bin: resolveAgentBin(cmd, { env }), args: ['stats', '--days', String(days)] };
  const { bin, args } = wrapCmdBin(spec.bin, spec.args);   // .cmd/.bat 在 Windows 上必须经 cmd.exe
  const runCwd = cwd || resolveCwd({ startDir, home });
  const startedAt = Date.now();
  return new Promise((resolve) => {
    execFileFn(bin, args, { cwd: runCwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: withAgentEnv(env) }, (err, stdout, stderr) => {
      const persisted = persistStatsOutput(statsFile, stdout);
      const raw = persisted.raw;
      resolve({
        agent: cmd, days, cmdline: [spec.bin, ...spec.args].join(' '), bin: spec.bin, args: spec.args,
        ok: !err, error: err ? String((err && err.message) || err) : '', code: (err && err.code) || null,
        raw, stderr: String(stderr || ''), parsed: parseStats(raw),
        cwd: runCwd, statsFileMtime: persisted.mtimeMs,
        durationMs: Date.now() - startedAt, collectedAt: Date.now(),
      });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 采集本机用量。命令来自 agent 配置的 statsCmd 模板（每个 agent 一套），未配置时回退 `<cmd> stats --days N`。
// 默认只跑一次（由上报器每 4 小时触发一次）；失败时由 statsFile 落盘回读兜底，不再重复拉起进程（避免弹窗）。
export function collectAgentStats({
  cmd = 'opencode', statsCmd = '', days = 60, timeoutMs = 20000, env = process.env,
  attempts = 1, retryDelayMs = 800, execFileFn = execFile, sleepFn = sleep,
  cwd = null, resolveCwd = resolveStatsCwd,   // 默认在 git 根目录执行（无 git 回退用户主目录）
  startDir = undefined,                       // 起始目录：从用户选中目录向下找 .git；空则交给 resolveStatsCwd 默认（process.cwd()）
  home = os.homedir(),
  statsFile = null,                           // 采集原文落盘路径（如 <数据目录>/cache/collaboration/stats.txt）
} = {}) {
  // Claude / Pi：直接解析本机会话日志（参考 claude 统计方式），不启 CLI、不闪窗
  if (isClaudeFamily(cmd) && !String(statsCmd || '').trim()) {
    return { agent: cmd, ...collectClaudeStats({ days, home }) };
  }
  if (isPiFamily(cmd) && !String(statsCmd || '').trim()) {
    return { agent: cmd, ...collectPiStats({ days, home }) };
  }
  if (isCodexFamily(cmd) && !String(statsCmd || '').trim()) {
    return { agent: cmd, ...collectCodexStats({ days, home }) };
  }
  const spec = parseStatsCmd(statsCmd, days, { env })
    || { bin: resolveAgentBin(cmd, { env }), args: ['stats', '--days', String(days)] };
  const { bin, args } = wrapCmdBin(spec.bin, spec.args);   // .cmd/.bat 在 Windows 上必须经 cmd.exe
  const cmdline = [spec.bin, ...spec.args].join(' ');
  const runCwd = cwd || resolveCwd({ startDir, home });
  const runOnce = () => new Promise((resolve) => {
    execFileFn(bin, args, { cwd: runCwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: withAgentEnv(env) }, (err, stdout) => {
      const captured = String(stdout || '');
      const persisted = persistStatsOutput(statsFile, captured);
      const raw = persisted.raw;
      if (err && !captured) { resolve({ error: String((err && err.message) || err), code: err && err.code, raw, cmdline, cwd: runCwd, statsFileMtime: persisted.mtimeMs }); return; }
      resolve({ ...parseStats(raw), raw, cmdline, collectedAt: Date.now(), cwd: runCwd, statsFileMtime: persisted.mtimeMs });
    });
  });
  return (async () => {
    const total = Math.max(1, attempts);
    let last = { error: 'not-run' };
    for (let i = 0; i < total; i += 1) {
      last = await runOnce();
      if (!last.error) return { agent: cmd, days, ...last };
      if (last.code === 'ENOENT') break;
      if (i < total - 1) await sleepFn(retryDelayMs);
    }
    return { agent: cmd, days, error: last.error, code: last.code, raw: last.raw || '', cmdline, cwd: last.cwd, statsFileMtime: last.statsFileMtime };
  })();
}
