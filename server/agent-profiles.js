import fs from 'node:fs';
import path from 'node:path';

function listDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.md$/i.test(e.name))
      .map((e) => e.name.replace(/\.md$/i, '').trim())
      .filter(Boolean);
  } catch { return []; }
}

export function listAgentProfiles(dirs = []) {
  const out = [];
  const seen = new Set();
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (!dir) continue;
    for (const name of listDir(dir)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function agentProfileDirs({ appDir = '', cwd = '', configRoot = '' } = {}) {
  const dirs = [];
  const add = (dir) => { if (dir && !dirs.includes(dir)) dirs.push(dir); };
  if (cwd) { add(path.join(cwd, '.opencode', 'agents')); add(path.join(cwd, '.opencode', 'agent')); }
  if (appDir) { add(path.join(appDir, '.opencode', 'agents')); add(path.join(appDir, '.opencode', 'agent')); }
  if (configRoot) add(path.join(configRoot, 'agents'));
  return dirs;
}
