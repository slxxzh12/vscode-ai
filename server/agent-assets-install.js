// 启动时把项目/包内 .opencode 下的 skills、workflows、agents 安装到已装好的 agent 目录，
// 让 opencode / Claude Code 启动时默认加载这些资源。
// 规则：只对已存在的 agent 根目录处理；只补缺失、不覆盖已有；幂等。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { opencodeConfigDir } from './llm-config.js';

// 源子目录名 → 目标子目录名（opencode 与 Claude Code 均用复数 agents）。
export const OPENCODE_ASSET_MAP = { skills: 'skills', workflows: 'workflows', agents: 'agents' };
export const CLAUDE_ASSET_MAP = { skills: 'skills', workflows: 'workflows', agents: 'agents' };

export const ASSET_SUBDIRS = ['skills', 'workflows', 'agents'];

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

// 默认目标：已存在的 opencode 配置目录与 ~/.claude。
export function defaultAgentAssetTargets({
  opencodeRoot = opencodeConfigDir(),
  claudeRoot = path.join(os.homedir(), '.claude'),
} = {}) {
  const out = [];
  if (isDir(opencodeRoot)) out.push({ id: 'opencode', label: 'opencode', root: opencodeRoot, map: OPENCODE_ASSET_MAP });
  if (isDir(claudeRoot)) out.push({ id: 'claude', label: 'Claude', root: claudeRoot, map: CLAUDE_ASSET_MAP });
  return out;
}

// 把 <sourceRoot>/.opencode/<sub> 下缺失的顶层条目复制到 <targetRoot>/<mappedSub>。
function copyMissingChildren(fromDir, toDir, logger) {
  const installed = [];
  const skipped = [];
  const errors = [];
  let entries = [];
  try { entries = fs.readdirSync(fromDir, { withFileTypes: true }); } catch { return { installed, skipped, errors }; }
  for (const e of entries) {
    if (e.name === 'skills-checked.json') continue;
    const to = path.join(toDir, e.name);
    if (fs.existsSync(to)) { skipped.push(e.name); continue; }
    try {
      fs.mkdirSync(toDir, { recursive: true });
      fs.cpSync(path.join(fromDir, e.name), to, { recursive: true });
      installed.push(e.name);
    } catch (err) {
      errors.push({ name: e.name, error: String((err && err.message) || err) });
      logger?.warn?.('agent asset copy failed', to, (err && err.message) || err);
    }
  }
  return { installed, skipped, errors };
}

// 安装资源。targets 缺省用 defaultAgentAssetTargets()；subdirs 缺省为 skills/workflows/agent。
export function installAgentAssets({ sourceRoot = process.cwd(), targets = null, subdirs = ASSET_SUBDIRS, logger = null } = {}) {
  const list = Array.isArray(targets) ? targets : defaultAgentAssetTargets();
  const subs = (Array.isArray(subdirs) ? subdirs : ASSET_SUBDIRS).filter((s) => ASSET_SUBDIRS.includes(s));
  const results = [];
  for (const t of list) {
    if (!t || !t.root) continue;
    const root = String(t.root);
    const map = t.map || {};
    const per = { id: t.id || '', label: t.label || t.id || '', root };
    let installedTotal = 0;
    for (const sub of subs) {
      const targetName = map[sub] || sub;
      const r = copyMissingChildren(path.join(sourceRoot, '.opencode', sub), path.join(root, targetName), logger);
      per[sub] = r;
      installedTotal += r.installed.length;
    }
    per.installed = installedTotal;
    results.push(per);
  }
  return {
    targets: results,
    installed: results.reduce((n, r) => n + r.installed, 0),
  };
}

// 启动入口：默认只装缺失的 skills/workflows/agent 到 opencode 与 Claude Code 目录。
export function installAgentAssetsAtStartup({ sourceRoot = process.cwd(), targets = null, subdirs = null, logger = null } = {}) {
  return installAgentAssets({ sourceRoot, targets, subdirs: subdirs || ASSET_SUBDIRS, logger });
}
