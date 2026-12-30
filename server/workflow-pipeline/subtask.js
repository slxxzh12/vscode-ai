import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveLangRoot } from '../workflow-store.js';
import { writeWorkflowHintIntoDir } from '../workflow-guard.js';
import { buildVerifyDocsHint, verifyShotsDir } from '../pipeline/self-verify.js';

// US 引用里的 /、\ 与 Windows 非法字符转成 _，避免多级目录 / 路径穿越。
export function safeUs(us) {
  return String(us || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '_')
    .slice(0, 120) || 'us';
}

export const CODEGEN_WF_NAME = '300_代码生成工作流';
export const CODEGEN_WF_NAMES = [
  CODEGEN_WF_NAME,
  '300_Code_Generation',
  '200_开发工作流',
  '200_Development_Workflow',
];

function looksLikeWorkflowDir(dir, name = '') {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    if (/^300_/i.test(name)) return true;
    if (fs.existsSync(path.join(dir, '.workflow.json'))) return true;
    return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isFile() && /\.md$/i.test(e.name));
  } catch { return false; }
}

// 定位代码生成/开发工作流目录：优先 <root>/300_...（旧布局）或 <root>/200_开发工作流；
// 否则在二级 <root>/<工作流目录>/300_... 里找（挂在开发工作流下）。
// root 兼容顶层语言目录（<workflowsDir>/<lang>/...）：先按当前语言解析，再回退原始目录。
export function findCodegenWorkflow(workflowsDir) {
  if (!workflowsDir) return null;
  const bases = Array.from(new Set([resolveLangRoot(workflowsDir), workflowsDir]));
  for (const base of bases) {
    for (const name of CODEGEN_WF_NAMES) {
      const top = path.join(base, name);
      if (looksLikeWorkflowDir(top, name)) return { dir: top, parentDir: base, name };
    }
    let entries = [];
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (/^(zh|zh-cn|en)$/i.test(e.name)) continue;
      const parentDir = path.join(base, e.name);
      for (const name of CODEGEN_WF_NAMES) {
        const cand = path.join(parentDir, name);
        if (looksLikeWorkflowDir(cand, name)) return { dir: cand, parentDir, name };
      }
    }
  }
  return null;
}

function two(n) {
  return String(n).padStart(2, '0');
}

function stampOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

function hash6(repoId, us, at) {
  return crypto.createHash('sha1').update(`${repoId || ''}|${us || ''}|${at}`).digest('hex').slice(0, 6);
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

// 生成给 AI 的任务提示词（路径 + 指令；中文属工作流提示词数据，非 UI 文案）。
export function subtaskPrompt({ us, docsDir, codeDir, base, verifyDir = '', verifyDocs = [], setup = null, dts = '' }) {
  const slash = (p) => String(p || '').replace(/\\/g, '/');
  const usDir = slash(path.join(docsDir, us));
  const lines = [
    '# 本次任务',
    '',
    '本次只处理下面这一个方案，禁止修改其它方案目录或无关代码。',
    '',
    `- 方案目录：${usDir}`,
    `- 文档仓：${slash(docsDir)}`,
    `- 代码仓：${slash(codeDir)}`,
    `- 基准分支：${base || 'master'}`,
    ...(dts ? [`- DTS 单号：${dts}`] : []),
    '',
    '请先阅读方案目录下的 方案设计.md、验收清单.md（及其引用的文件），理解需求后再按后续步骤执行。',
    '',
  ];
  const hint = buildVerifyDocsHint({ verifyDir, docs: verifyDocs, setup, shotsDir: verifyShotsDir(codeDir, us) });
  if (hint) lines.push('', hint, '');
  return lines.join('\n');
}

// 代码仓 MR 差异驱动模式的任务提示词：以 workflowDir/mr-diff/ 下的变更文件全文为准，忽略读取方案文档的步骤。
export function mrSubtaskPrompt({ mergeUrl, provider = '', mrNumber = '', us = '', diffRel = 'mr-diff', codeDir, base, verifyDir = '', verifyDocs = [], setup = null, dts = '' }) {
  const slash = (p) => String(p || '').replace(/\\/g, '/');
  const mrLabel = `${provider || ''}${mrNumber ? ` #${mrNumber}` : ''}`.trim();
  const lines = [
    '# 本次任务（代码仓 MR 差异驱动）',
    '',
    '本次只处理下面这一个合并请求的代码改动，禁止修改无关代码。',
    '',
    `- 合并请求：${mergeUrl}`,
    ...(mrLabel ? [`- 来源平台：${mrLabel}`] : []),
    `- 差异文件目录：${diffRel}/（本任务工作流目录下，含 MANIFEST.md 与变更文件完整新版本全文）`,
    `- 代码仓：${slash(codeDir)}`,
    `- 基准分支：${base || 'master'}`,
    ...(dts ? [`- DTS 单号：${dts}`] : []),
    '',
    `请以差异文件目录下的 MANIFEST.md 与变更文件全文为准，在代码仓中实现与这些差异文件等价的改动；` +
      '本任务没有方案文档，工作流中关于读取 docs/version 方案文档（方案设计.md、验收清单.md）的步骤请忽略。',
    '',
  ];
  const hint = buildVerifyDocsHint({ verifyDir, docs: verifyDocs, setup, shotsDir: verifyShotsDir(codeDir, us) });
  if (hint) lines.push('', hint, '');
  return lines.join('\n');
}

// 复制 sourceWorkflowDir 全部文件到 <subtaskRoot>/<repoId>/<safeUs>/<stamp>_<hash>/，
// 删除复制来的 100_*.md，在最前面写入生成的 001_任务提示词.md（可传 prompt 覆盖）。
export function createSubtaskWorkflow({ subtaskRoot, sourceWorkflowDir, repoId, us, docsDir, codeDir, base, verifyDir = '', verifyDocs = [], setup = null, dts = '', prompt = '', now = Date.now } = {}) {
  if (!subtaskRoot || !sourceWorkflowDir || !us) return { error: 'bad-args' };
  if (!fs.existsSync(sourceWorkflowDir)) return { error: 'no-source' };
  const at = typeof now === 'function' ? now() : now;
  const workflowId = `${stampOf(at)}_${hash6(repoId, us, at)}`;
  const dir = path.join(subtaskRoot, safeUs(repoId || 'default'), safeUs(us), workflowId);
  try {
    copyTree(sourceWorkflowDir, dir);
    // 支持语言子目录：根目录与各语言子目录里的 100_*.md 都替换成生成的任务提示词。
    const promptTargets = [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name))];
    for (const d of promptTargets) {
      for (const name of fs.readdirSync(d)) {
        if (/^100_.*\.md$/i.test(name)) fs.rmSync(path.join(d, name), { force: true });
      }
    }
    const text = String(prompt || '').trim()
      ? String(prompt)
      : subtaskPrompt({ us, docsDir, codeDir, base, verifyDir, verifyDocs, setup, dts });
    for (const d of promptTargets) {
      fs.writeFileSync(path.join(d, '001_任务提示词.md'), text, 'utf8');
      writeWorkflowHintIntoDir(d, dir, codeDir);
    }
    return { dir, workflowId };
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { error: 'subtask-create-failed', message: String((e && e.message) || e) };
  }
}

function isSnapName(name) {
  return /^\d{8}_\d{6}_[0-9a-f]{6}$/i.test(name);
}

// 删除 <subtaskRoot>/<repo>/<us>/ 下 mtime 早于 maxAgeDays 的快照目录；尽量清空上层目录。
export function pruneSubtasks({ subtaskRoot, maxAgeDays = 30, now = Date.now } = {}) {
  if (!subtaskRoot || !fs.existsSync(subtaskRoot)) return { removed: 0 };
  const at = typeof now === 'function' ? now() : now;
  const cutoff = at - maxAgeDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  const dropIfEmpty = (d) => { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch { /* ignore */ } };
  for (const repo of fs.readdirSync(subtaskRoot, { withFileTypes: true })) {
    if (!repo.isDirectory()) continue;
    const repoDir = path.join(subtaskRoot, repo.name);
    for (const us of fs.readdirSync(repoDir, { withFileTypes: true })) {
      if (!us.isDirectory()) continue;
      const usDir = path.join(repoDir, us.name);
      for (const snap of fs.readdirSync(usDir, { withFileTypes: true })) {
        if (!snap.isDirectory() || !isSnapName(snap.name)) continue;
        const snapDir = path.join(usDir, snap.name);
        let mt = 0;
        try { mt = fs.statSync(snapDir).mtimeMs; } catch { continue; }
        if (mt < cutoff) {
          try { fs.rmSync(snapDir, { recursive: true, force: true }); removed += 1; } catch { /* ignore */ }
        }
      }
      dropIfEmpty(usDir);
    }
    dropIfEmpty(repoDir);
  }
  return { removed };
}
