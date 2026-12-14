import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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

// 定位代码生成工作流目录：优先 <workflowsDir>/300_...（旧布局）；
// 否则在二级 <workflowsDir>/<工作流目录>/300_... 里找（新布局：挂在开发工作流下）。
export function findCodegenWorkflow(workflowsDir) {
  if (!workflowsDir) return null;
  const top = path.join(workflowsDir, CODEGEN_WF_NAME);
  if (fs.existsSync(top)) return { dir: top, parentDir: workflowsDir, name: CODEGEN_WF_NAME };
  let entries = [];
  try { entries = fs.readdirSync(workflowsDir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const parentDir = path.join(workflowsDir, e.name);
    const cand = path.join(parentDir, CODEGEN_WF_NAME);
    if (fs.existsSync(cand)) return { dir: cand, parentDir, name: CODEGEN_WF_NAME };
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
export function subtaskPrompt({ us, docsDir, codeDir, base }) {
  const slash = (p) => String(p || '').replace(/\\/g, '/');
  const usDir = slash(path.join(docsDir, us));
  return [
    '# 本次任务',
    '',
    '本次只处理下面这一个方案，禁止修改其它方案目录或无关代码。',
    '',
    `- 方案目录：${usDir}`,
    `- 文档仓：${slash(docsDir)}`,
    `- 代码仓：${slash(codeDir)}`,
    `- 基准分支：${base || 'master'}`,
    '',
    '请先阅读方案目录下的 方案设计.md、验收清单.md（及其引用的文件），理解需求后再按后续步骤执行。',
    '',
  ].join('\n');
}

// 复制 sourceWorkflowDir 全部文件到 <subtaskRoot>/<repoId>/<safeUs>/<stamp>_<hash>/，
// 删除复制来的 100_*.md，写入生成的 100_任务提示词.md。
export function createSubtaskWorkflow({ subtaskRoot, sourceWorkflowDir, repoId, us, docsDir, codeDir, base, now = Date.now } = {}) {
  if (!subtaskRoot || !sourceWorkflowDir || !us) return { error: 'bad-args' };
  if (!fs.existsSync(sourceWorkflowDir)) return { error: 'no-source' };
  const at = typeof now === 'function' ? now() : now;
  const workflowId = `${stampOf(at)}_${hash6(repoId, us, at)}`;
  const dir = path.join(subtaskRoot, safeUs(repoId || 'default'), safeUs(us), workflowId);
  try {
    copyTree(sourceWorkflowDir, dir);
    for (const name of fs.readdirSync(dir)) {
      if (/^100_.*\.md$/i.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
    fs.writeFileSync(path.join(dir, '100_任务提示词.md'), subtaskPrompt({ us, docsDir, codeDir, base }), 'utf8');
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
