import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const PACKAGE_ROOT = path.dirname(SERVER_DIR);
export const WORKFLOWS_TIMER_SEED_DIR = path.join(PACKAGE_ROOT, '.opencode', 'workflows_timer');

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function hasMd(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'));
  } catch { return false; }
}

// 查找 workflows_timer 下的内部工作流（inner/<name>）：优先数据目录，再回退包内种子目录。
export function findInnerWorkflowDir({ workflowsDir = '', name = '' } = {}) {
  const wfName = String(name || '').trim();
  if (!wfName) return '';
  const roots = [];
  if (workflowsDir) {
    roots.push(path.join(workflowsDir, 'inner', wfName));
    roots.push(path.join(workflowsDir, wfName));
    roots.push(path.join(workflowsDir, 'zh-CN', wfName));
    roots.push(path.join(workflowsDir, 'en', wfName));
  }
  roots.push(path.join(WORKFLOWS_TIMER_SEED_DIR, 'inner', wfName));
  roots.push(path.join(WORKFLOWS_TIMER_SEED_DIR, wfName));
  for (const dir of roots) {
    if (isDir(dir) && hasMd(dir)) return dir;
  }
  return '';
}

export function copyWorkflowTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyWorkflowTree(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

export function renderWorkflowTemplate(text, vars = {}) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (all, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : all
  ));
}

// 把内部工作流模板复制到运行目录并替换 {{占位符}}，形成可执行的会话临时工作流。
export function prepareInnerWorkflow({ sourceDir, destRoot, name, vars = {} } = {}) {
  const wfName = String(name || '').trim();
  const wfDir = path.join(destRoot, wfName);
  copyWorkflowTree(sourceDir, wfDir);
  for (const entry of fs.readdirSync(wfDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(wfDir, entry.name);
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, renderWorkflowTemplate(text, vars), 'utf8');
  }
  return { dir: wfDir, parentDir: destRoot, name: wfName };
}

// 直接读取并渲染内部工作流的提示词模板（用于拼装上下文提示等场景）。
export function readInnerWorkflowTemplate({ workflowsDir = '', name = '', file = '', vars = {} } = {}) {
  const dir = findInnerWorkflowDir({ workflowsDir, name });
  if (!dir) return '';
  let fileName = String(file || '').trim();
  if (!fileName) {
    try {
      fileName = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.md')).sort()[0] || '';
    } catch { return ''; }
  }
  if (!fileName) return '';
  const target = path.join(dir, fileName);
  try {
    return renderWorkflowTemplate(fs.readFileSync(target, 'utf8'), vars).trim();
  } catch { return ''; }
}
