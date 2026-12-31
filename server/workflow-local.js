// 项目级本地工作流：同时读取 <目录>/.opencode/workflows（默认/随包发布）与
// <目录>/.void/workflows（历史/团队本地），并与系统默认工作流合并。
// 规则：本地定义优先排在最前、同名覆盖默认内容，默认工作流仍全部保留；按目录顺序去重（先出现者优先）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sortWorkflows } from '@devflow/shared/workflow-xml';
import { readWorkflowsDir, readWorkflowFolder } from './workflow-store.js';
import { mergeWorkflowList, preferLocalFirst } from './collaboration/workflow-merge.js';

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
      const key = String(w.label || w.id).trim();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

export function mergeLocalWorkflows(base = [], dirs = [], logger = null, options = {}) {
  const local = readLocalWorkflows(dirs, logger, options);
  if (!local.length) return base;
  return preferLocalFirst(sortWorkflows(mergeWorkflowList(base, local)), local);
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
