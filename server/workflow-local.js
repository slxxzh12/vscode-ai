// 项目级本地工作流：同时读取 <目录>/.opencode/workflows（默认/随包发布）与
// <目录>/.void/workflows（历史/团队本地），按优先级分层合并，同名只保留最高优先级来源。
// 优先级：项目 .opencode > 用户目录 ~/.config/opencode/workflows > 服务器（数据目录）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { sortWorkflows } from '@devflow/shared/workflow-xml';
import { readWorkflowsDir, readWorkflowFolder } from './workflow-store.js';

export function workflowKey(w) {
  return String((w && (w.label || w.id)) || '').trim();
}

export function opencodeConfigDir() {
  return process.env.DEVFLOW_OPENCODE_CONFIG || path.join(os.homedir(), '.config', 'opencode');
}

export function localWorkflowDir(baseDir) {
  return baseDir ? path.join(baseDir, '.opencode', 'workflows') : '';
}

// 临时工作流写到 agent 运行目录（用户工作目录）下的 .opencode/workflows_temp，随会话工作流栏展示。
export function tempWorkflowRoot(baseDir) {
  return baseDir ? path.join(baseDir, '.opencode', 'workflows_temp') : '';
}

// 内部任务（文档扫描/初始化/梳理）的临时工作流根目录：
// <工作目录>/.opencode/workflows_temp/<任务标题>_<时间数字+随机数>/<工作流名>，
// 路径里带扫描标题与临时数字，避免同名任务/并发执行互相覆盖。
export function taskTempWorkflowRoot(baseDir, title, now = Date.now()) {
  const root = tempWorkflowRoot(baseDir);
  if (!root) return '';
  const safeTitle = String(title || 'workflow')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'workflow';
  const d = new Date(now);
  const two = (n) => String(n).padStart(2, '0');
  const num = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}${String(d.getMilliseconds()).padStart(3, '0')}${crypto.randomBytes(2).toString('hex')}`;
  return path.join(root, `${safeTitle}_${num}`);
}

// 读取来源：.opencode 优先（打包只带这处），.void 作为历史/本地补充。
export function localWorkflowDirs(baseDir) {
  if (!baseDir) return [];
  return [
    path.join(baseDir, '.opencode', 'workflows'),
    path.join(baseDir, '.void', 'workflows'),
  ];
}

// 全局 opencode 工作流目录：%USERPROFILE%/.config/opencode/workflows
export function globalWorkflowDirs() {
  const root = path.join(opencodeConfigDir(), 'workflows');
  try { if (!fs.statSync(root).isDirectory()) return []; } catch { return []; }
  return [root];
}

function hasDirectMd(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'));
  } catch { return false; }
}

export function readLocalWorkflows(dirs = [], logger = null, options = {}) {
  const out = [];
  const seen = new Set();
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (!dir) continue;
    let st = null;
    try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    let list = [];
    if (hasDirectMd(dir)) {
      const single = readWorkflowFolder(dir, logger, options);
      list = single ? [single] : [];
    } else {
      list = readWorkflowsDir(dir, logger, options);
    }
    for (const w of list) {
      const key = workflowKey(w);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

// 按来源优先级合并（单一入口）：layers 从高到低排列，同名只保留先出现的那一份，
// 低优先级来源（如服务器/数据目录）的同名项直接不再显示，不做二次覆盖/重排。
export function resolveWorkflowsByPriority(layers = []) {
  const out = [];
  const seen = new Set();
  for (const layer of Array.isArray(layers) ? layers : []) {
    for (const w of Array.isArray(layer) ? layer : []) {
      if (!w) continue;
      const key = workflowKey(w);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

export function mergeLocalWorkflows(base = [], dirs = [], logger = null, options = {}) {
  const local = readLocalWorkflows(dirs, logger, options);
  if (!local.length) return base;
  return resolveWorkflowsByPriority([local, sortWorkflows(base)]);
}

// 提示词增改落点：合并列表同名时保留默认 id，但内容来自本地，所以本地要按 id 或 label 再匹配一次。
// 返回 { source:'local'|'global', workflowId }；都找不到返回 null。
export function resolveWorkflowSource(localList = [], globalList = [], { workflowId, workflowLabel, stageId } = {}) {
  const hasStage = (wf) => !!wf && (wf.stages || []).some((s) => s.id === stageId);
  let localWf = localList.find((w) => w && w.id === workflowId);
  if (!localWf && workflowLabel) {
    const key = String(workflowLabel).trim();
    localWf = localList.find((w) => w && String(w.label || '').trim() === key);
  }
  if (hasStage(localWf)) return { source: 'local', workflowId: localWf.id };
  const globalWf = globalList.find((w) => w && w.id === workflowId);
  if (hasStage(globalWf)) return { source: 'global', workflowId };
  return null;
}
