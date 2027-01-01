import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { findInnerWorkflowDir, prepareInnerWorkflow, readInnerWorkflowTemplate } from '../workflow-pipeline/inner-workflow.js';

const CONFIG_NAMES = ['verify.config.json', 'verify.json'];
const MAX_OUTPUT = 20000;
const DEFAULT_TIMEOUT = 5 * 60 * 1000;
const MAX_TIMEOUT = 30 * 60 * 1000;
const SKIP_DIRS = new Set(['.git', 'node_modules']);

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 把配置里的相对路径安全解析到 base 内；绝对路径、空路径、越界（..）一律返回空串。
function safeJoin(base, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s || path.isAbsolute(s)) return '';
  const abs = path.resolve(base, s);
  if (!inside(base, abs) || abs === path.resolve(base)) return '';
  return abs;
}

function copyRecursive(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      copyRecursive(path.join(src, e.name), path.join(dest, e.name));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

export function findSelfVerifyConfig(verifyDir) {
  const dir = String(verifyDir || '').trim();
  if (!dir) return '';
  for (const name of CONFIG_NAMES) {
    const file = path.join(dir, name);
    try { if (fs.statSync(file).isFile()) return file; } catch { /* try next */ }
  }
  return '';
}

export function normalizeSelfVerifyConfig(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const setup = obj.setup && typeof obj.setup === 'object' && !Array.isArray(obj.setup) ? obj.setup : obj;
  const files = [];
  const rawFiles = Array.isArray(setup.files) ? setup.files : [];
  for (const item of rawFiles) {
    if (!item || typeof item !== 'object') continue;
    const to = String(item.to == null ? '' : item.to).trim();
    const from = String(item.from == null ? '' : item.from).trim();
    const content = typeof item.content === 'string' ? item.content : null;
    if (!to || (!from && content == null)) continue;
    files.push({ to, from, content });
  }
  const commands = [];
  const rawCommands = Array.isArray(setup.commands) ? setup.commands : [];
  for (const c of rawCommands) {
    const s = typeof c === 'string' ? c.trim() : '';
    if (s) commands.push(s);
  }
  const tRaw = Number(setup.timeoutMs);
  const timeoutMs = Number.isFinite(tRaw) && tRaw > 0 ? Math.min(MAX_TIMEOUT, Math.max(1000, tRaw)) : DEFAULT_TIMEOUT;
  return { files, commands, timeoutMs };
}

export function readSelfVerifyConfig(verifyDir) {
  const dir = String(verifyDir || '').trim();
  if (!dir || !isDir(dir)) return { error: 'bad-verify-dir' };
  const file = findSelfVerifyConfig(dir);
  if (!file) return { config: { files: [], commands: [], timeoutMs: DEFAULT_TIMEOUT }, file: '' };
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { error: 'bad-config', file }; }
  return { config: normalizeSelfVerifyConfig(raw), file };
}

function defaultRunCommand(command, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let done = false;
    let child;
    const finish = (r) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    try {
      child = spawn(command, { cwd, shell: true, windowsHide: true, env: process.env });
    } catch (e) {
      resolve({ exitCode: -1, timedOut: false, ok: false, stdout: '', stderr: String(e?.message || e) });
      return;
    }
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish({ exitCode: -1, timedOut: true, ok: false, stdout, stderr });
    }, timeoutMs) : null;
    if (timer) timer.unref?.();
    child.stdout?.on('data', (c) => { if (stdout.length < MAX_OUTPUT) stdout += String(c); });
    child.stderr?.on('data', (c) => { if (stderr.length < MAX_OUTPUT) stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      finish({ exitCode: -1, timedOut: false, ok: false, stdout, stderr: String(e?.message || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const exitCode = Number.isInteger(code) ? code : -1;
      finish({ exitCode, timedOut, ok: exitCode === 0 && !timedOut, stdout, stderr });
    });
  });
}

// 按开发自验证目录的配置一键设置代码仓：写入/复制文件 → 执行 setup 命令。
export async function applySelfVerifySetup({ verifyDir, codeDir } = {}, { runCommand = defaultRunCommand } = {}) {
  const vDir = path.resolve(String(verifyDir || '').trim());
  const cDir = path.resolve(String(codeDir || '').trim());
  if (!String(verifyDir || '').trim() || !isDir(vDir)) return { ok: false, error: 'bad-verify-dir' };
  if (!String(codeDir || '').trim() || !isDir(cDir)) return { ok: false, error: 'bad-code-dir' };
  const read = readSelfVerifyConfig(vDir);
  if (read.error) return { ok: false, error: read.error, configFile: read.file || '' };
  const cfg = read.config;

  const files = [];
  const errors = [];
  for (const item of cfg.files) {
    const target = safeJoin(cDir, item.to);
    if (!target) { errors.push(`bad-target: ${item.to}`); files.push({ to: item.to, action: 'failed', error: 'bad-target' }); continue; }
    try {
      if (item.from) {
        const src = safeJoin(vDir, item.from);
        if (!src || !fs.existsSync(src)) {
          errors.push(`missing-source: ${item.from}`);
          files.push({ to: item.to, from: item.from, action: 'failed', error: 'missing-source' });
          continue;
        }
        copyRecursive(src, target);
        files.push({ to: item.to, from: item.from, action: 'copied' });
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, item.content == null ? '' : String(item.content), 'utf8');
        files.push({ to: item.to, action: 'written' });
      }
    } catch (e) {
      const err = String(e?.code || e?.message || e);
      errors.push(`file-failed: ${item.to}: ${err}`);
      files.push({ to: item.to, action: 'failed', error: err });
    }
  }
  if (errors.length) {
    return { ok: false, error: 'setup-files-failed', detail: errors[0], files, commands: [], configFile: read.file || '' };
  }

  const commands = [];
  for (const cmd of cfg.commands) {
    const r = await runCommand(cmd, { cwd: cDir, timeoutMs: cfg.timeoutMs });
    commands.push({
      command: cmd,
      exitCode: Number.isInteger(r?.exitCode) ? r.exitCode : -1,
      timedOut: !!r?.timedOut,
      ok: !!r?.ok,
      stdout: String(r?.stdout || '').slice(0, MAX_OUTPUT),
      stderr: String(r?.stderr || '').slice(0, MAX_OUTPUT),
    });
    if (!r?.ok) {
      return {
        ok: false, error: r?.timedOut ? 'setup-command-timeout' : 'setup-command-failed',
        detail: cmd, files, commands, configFile: read.file || '',
      };
    }
  }

  return { ok: true, error: null, files, commands, configFile: read.file || '' };
}

// 列出开发自验证目录下的验证 Markdown（递归，按相对路径排序）。
export function listVerifyDocs(verifyDir, { limit = 200 } = {}) {
  const dir = String(verifyDir || '').trim();
  if (!dir || !isDir(dir)) return [];
  const out = [];
  const walk = (cur) => {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.isFile()) continue;
      if (!e.name.toLowerCase().endsWith('.md')) continue;
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (!out.includes(rel)) out.push(rel);
      if (out.length >= limit) return;
    }
  };
  walk(dir);
  return out.sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

// 从流水线配置的目录推导「开发自验证」路径：优先方案目录同级的 verify（如 docs/version → docs/verify），
// 其次使用流水线配置里显式填写的 verify 路径，最后回退文档仓根目录下的 verify。
export function resolveVerifyDir({ solutionDir = '', verifyPath = '', docsRoot = '' } = {}) {
  const candidates = [];
  // 流水线显式配置的 verify 目录优先，其次按方案目录推导同级 verify，最后回退文档仓根下 verify
  const vp = String(verifyPath || '').trim();
  if (vp) candidates.push(path.resolve(vp));
  const sol = String(solutionDir || '').trim();
  if (sol) {
    const abs = path.resolve(sol);
    const base = path.basename(abs).toLowerCase();
    if (base === 'version' || base === 'versions') candidates.push(path.join(path.dirname(abs), 'verify'));
    else candidates.push(path.join(abs, 'verify'));
  }
  const root = String(docsRoot || '').trim();
  if (root) candidates.push(path.join(path.resolve(root), 'verify'));
  for (const c of candidates) {
    if (isDir(c)) return c;
  }
  return '';
}

export function verifyShotsDir(codeDir, us) {
  const raw = String(us || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '_').slice(0, 120) || 'us';
  return path.join(String(codeDir || ''), '.devflow', 'verify', raw);
}

const VERIFY_IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

// 列出自验证截图目录下的图片（递归，返回相对该目录的 POSIX 路径，按路径排序）。
export function listVerifyImages(dir, { limit = 40 } = {}) {
  const root = String(dir || '').trim();
  if (!root || !isDir(root)) return [];
  const out = [];
  const walk = (cur) => {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.isFile() || !VERIFY_IMAGE_RE.test(e.name)) continue;
      out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out.sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function verifyDocsListText(verifyDir, docs, { indent = '' } = {}) {
  const vDir = String(verifyDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const list = Array.isArray(docs) ? docs : [];
  if (!list.length) return `${indent}- （无 Markdown 验证文档）`;
  return list.map((d) => `${indent}- ${vDir}/${d}`).join('\n');
}

function verifySetupSummaryText(setup) {
  if (!(setup && setup.ok)) return '';
  const nFiles = Array.isArray(setup.files) ? setup.files.length : 0;
  const nCmds = Array.isArray(setup.commands) ? setup.commands.length : 0;
  return readInnerWorkflowTemplate({
    name: 'code_pipeline_verify_setup',
    vars: { files: nFiles, cmds: nCmds },
  });
}

// 供代码生成工作流使用：把开发自验证目录、验证文档与退出条件写入上下文/任务提示词。
// 提示词模板统一放在 .opencode/workflows_timer/inner/code_pipeline_verify_hint/。
export function buildVerifyDocsHint({ verifyDir = '', docs = [], setup = null, shotsDir = '' } = {}) {
  const vDir = String(verifyDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const sDir = String(shotsDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const list = Array.isArray(docs) ? docs : [];
  if (!vDir && !list.length && !sDir) return '';
  const shotsBlock = sDir
    ? readInnerWorkflowTemplate({ name: 'code_pipeline_verify_shots', vars: { dir: sDir } }) + '\n'
    : '';
  const setupSummary = verifySetupSummaryText(setup);
  return readInnerWorkflowTemplate({
    name: 'code_pipeline_verify_hint',
    vars: {
      verifyDir: vDir || '（未配置）',
      verifyDocsList: verifyDocsListText(vDir, list),
      setupSummary: setupSummary ? `${setupSummary}\n` : '',
      shotsBlock,
    },
  });
}

export function buildSelfVerifyPrompt({ verifyDir, codeDir, docs = [], setup = null } = {}) {
  const vDir = String(verifyDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const cDir = String(codeDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const list = Array.isArray(docs) ? docs : [];
  const setupSummary = verifySetupSummaryText(setup);
  return readInnerWorkflowTemplate({
    name: 'code_pipeline_self_verify',
    vars: {
      verifyDir: vDir,
      codeDir: cDir,
      verifyDocsList: list.length ? list.map((d) => `   - ${vDir}/${d}`).join('\n') : '   - （无）',
      setupSummary: setupSummary ? `${setupSummary}\n` : '',
    },
  });
}

// 准备“开发自验证”会话临时工作流（模板来自 workflows_timer/inner/code_pipeline_self_verify）。
export function prepareSelfVerifyWorkflow({ destRoot, verifyDir, codeDir, docs = [], setup = null, workflowsDir = '' } = {}) {
  const name = 'code_pipeline_self_verify';
  const sourceDir = findInnerWorkflowDir({ workflowsDir, name });
  if (!sourceDir) return null;
  const vDir = String(verifyDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const cDir = String(codeDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const list = Array.isArray(docs) ? docs : [];
  const setupSummary = verifySetupSummaryText(setup);
  return prepareInnerWorkflow({
    sourceDir,
    destRoot,
    name,
    vars: {
      verifyDir: vDir,
      codeDir: cDir,
      verifyDocsList: list.length ? list.map((d) => `   - ${vDir}/${d}`).join('\n') : '   - （无）',
      setupSummary: setupSummary ? `${setupSummary}\n` : '',
    },
  });
}
