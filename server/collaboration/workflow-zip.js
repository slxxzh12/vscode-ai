import fs from 'node:fs';
import path from 'node:path';
import { readZip } from './zip.js';
import { writeWorkflowDirHintFile } from '../workflow-guard.js';

const PREFIX_RE = /^\d+_/;

export function stripWorkflowPrefix(name) {
  return String(name || '').replace(PREFIX_RE, '');
}

function workflowKey(name) {
  return stripWorkflowPrefix(name).trim().toLowerCase();
}

function isIgnored(rel) {
  const parts = rel.split('/');
  if (parts.some((p) => p === '__MACOSX' || p === '.DS_Store' || p === 'Thumbs.db')) return true;
  if (parts[parts.length - 1] === '.DS_Store') return true;
  return false;
}

function readEntries(zip) {
  const entries = [];
  for (const e of readZip(zip)) {
    const name = String(e.name || '').replace(/\\/g, '/');
    if (!name || name.endsWith('/')) continue;
    if (isIgnored(name)) continue;
    entries.push({ name, data: e.data });
  }
  return entries;
}

function hasWorkflowContent(entries, dir) {
  const prefix = `${dir}/`;
  for (const e of entries) {
    if (!e.name.startsWith(prefix)) continue;
    const rest = e.name.slice(prefix.length);
    if (!rest) continue;
    const seg = rest.split('/');
    if (seg.length === 1 && /\.md$/i.test(seg[0])) return true;
    if (seg.length === 2 && /^[a-z]{2}(-[A-Za-z]{2,4})?$/i.test(seg[0]) && /\.md$/i.test(seg[1])) return true;
  }
  return false;
}

function unwrapEntries(entries) {
  if (!entries.length) return entries;
  const tops = new Set(entries.map((e) => e.name.split('/')[0]));
  if (tops.size !== 1) return entries;
  const top = [...tops][0];
  const minDepth = Math.min(...entries.map((e) => e.name.split('/').length));
  if (minDepth < 3) return entries;
  if (hasWorkflowContent(entries, top)) return entries;
  return entries
    .map((e) => ({ name: e.name.slice(top.length + 1), data: e.data }))
    .filter((e) => e.name);
}

function resolveInside(root, rel) {
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error('unsafe-path');
  return abs;
}

// 扁平 zip（根目录直接放 .md 文件，没有工作流目录层）→ 用 zip 文件名包一层工作流目录
function flatWorkflowName(name) {
  const base = String(name || '').trim().replace(/\.zip$/i, '');
  const safe = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  return (safe || 'workflow').slice(0, 80);
}

function wrapFlatEntries(entries, workflowName) {
  if (entries.some((e) => /\.md$/i.test(e.name))) {
    const id = flatWorkflowName(workflowName);
    return {
      entries: entries.map((e) => ({ name: `${id}/${e.name}`, data: e.data })),
      workflows: [{ id, label: stripWorkflowPrefix(id) || id }],
    };
  }
  return null;
}

function removeExistingWorkflows(destDir, workflowKeySet) {
  let existing = [];
  try { existing = fs.readdirSync(destDir, { withFileTypes: true }); } catch { return; }
  for (const d of existing) {
    if (!d.isDirectory()) continue;
    if (!workflowKeySet.has(workflowKey(d.name))) continue;
    try { fs.rmSync(path.join(destDir, d.name), { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// 解析并安装工作流 zip：顶层每个 <数字前缀_工作流>/ 目录视为一个工作流（内部可含 .md 与语言子目录）。
// 同名（去掉数字前缀后相同）覆盖已有目录；返回安装的工作流列表。
export function extractWorkflowZip(zip, { destDir, logger = null, workflowName = '', workDir = '', language = '' } = {}) {
  let entries;
  try { entries = readEntries(zip); } catch (e) {
    const err = new Error('invalid-zip');
    err.code = 'invalid-zip';
    err.cause = e;
    throw err;
  }
  entries = unwrapEntries(entries);
  const toplevel = [...new Set(entries.map((e) => e.name.split('/')[0]).filter(Boolean))];
  let workflows = [];
  for (const dir of toplevel) {
    if (hasWorkflowContent(entries, dir)) workflows.push({ id: dir, label: stripWorkflowPrefix(dir) || dir });
  }
  if (!workflows.length) {
    const flat = wrapFlatEntries(entries, workflowName);
    if (flat) { entries = flat.entries; workflows = flat.workflows; }
  }
  if (!workflows.length) {
    const err = new Error('no-workflow');
    err.code = 'no-workflow';
    throw err;
  }
  if (!destDir) {
    const err = new Error('no-dest-dir');
    err.code = 'no-dest-dir';
    throw err;
  }
  fs.mkdirSync(destDir, { recursive: true });
  const wanted = new Set(workflows.map((w) => workflowKey(w.id)));
  removeExistingWorkflows(destDir, wanted);
  const idSet = new Set(workflows.map((w) => w.id));
  let files = 0;
  for (const e of entries) {
    const top = e.name.split('/')[0];
    if (!idSet.has(top)) continue;
    const abs = resolveInside(destDir, e.name);
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, e.data);
      files += 1;
    } catch (err) {
      logger?.warn?.('workflow zip write failed', e.name, (err && err.message) || err);
    }
  }
  for (const w of workflows) {
    writeWorkflowDirHintFile(path.join(destDir, w.id), workDir, language);
  }
  return { workflows, files };
}
