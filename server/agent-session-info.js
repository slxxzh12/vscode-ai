import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isOpencodeAgent } from './agent-resume.js';

// 候选 opencode.db 及其对应的 XDG_DATA_HOME（恢复会话时要让 agent 去同一个数据目录找会话）。
function candidateList({ portDataDir = '', home = os.homedir(), xdgDataHome = process.env.XDG_DATA_HOME } = {}) {
  const out = [];
  const seen = new Set();
  const add = (dbFile, xdg) => {
    if (!dbFile) return;
    const key = path.resolve(dbFile);
    if (seen.has(key)) return;
    try { if (!fs.statSync(dbFile).isFile()) return; } catch { return; }
    seen.add(key);
    out.push({ dbFile, xdgDataHome: xdg || '' });
  };
  if (portDataDir) {
    const base = path.join(String(portDataDir), 'opencode-data');
    add(path.join(base, 'opencode', 'opencode.db'), base);
    add(path.join(base, 'opencode.db'), base);
  }
  if (xdgDataHome && String(xdgDataHome).trim()) {
    const xdg = String(xdgDataHome).trim();
    add(path.join(xdg, 'opencode', 'opencode.db'), xdg);
  }
  const homeBase = path.join(home, '.local', 'share');
  add(path.join(homeBase, 'opencode', 'opencode.db'), homeBase);
  return out;
}

// 从 opencode/nga 的会话数据库查某个 agent 会话 ID 的目录与标题，供 URL 深链按 agent+sessionid 恢复时定位 cwd。
export function opencodeDbCandidates(opts = {}) {
  return candidateList(opts).map((x) => x.dbFile);
}

export function readOpencodeSessionInfo(dbFile, sessionId) {
  if (!dbFile || !sessionId) return null;
  let db;
  try { db = new DatabaseSync(dbFile, { readOnly: true }); } catch { return null; }
  try {
    const row = db.prepare('SELECT directory, title FROM session WHERE id = ?').get(String(sessionId));
    if (!row || !row.directory) return null;
    return { cwd: String(row.directory), title: String(row.title || '') };
  } catch {
    return null;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

export function matchProjectId(projects, cwd) {
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const c = norm(cwd);
  if (!c) return null;
  const hit = (Array.isArray(projects) ? projects : []).find((p) => norm(p?.root) === c);
  return hit?.id || null;
}

export function resolveAgentSessionInfo({ agent, agentSessionId, portDataDir = '', home, xdgDataHome, projects = [] } = {}) {
  if (!agent || !agentSessionId) return null;
  if (!isOpencodeAgent(agent)) return null;
  for (const cand of candidateList({ portDataDir, home, xdgDataHome })) {
    const info = readOpencodeSessionInfo(cand.dbFile, agentSessionId);
    if (!info) continue;
    return {
      ...info,
      projectId: matchProjectId(projects, info.cwd),
      ...(cand.xdgDataHome ? { xdgDataHome: cand.xdgDataHome } : {}),
    };
  }
  return null;
}
