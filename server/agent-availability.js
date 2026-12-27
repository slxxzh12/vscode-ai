import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

function firstCommandToken(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1);
    return end > 0 ? raw.slice(1, end) : raw.replace(/"/g, '');
  }
  return raw.split(/\s+/)[0];
}

export function isCommandAvailable(cmd, { env = process.env, platform = process.platform } = {}) {
  const token = firstCommandToken(cmd);
  if (!token) return false;
  const exts = platform === 'win32'
    ? String(env.PATHEXT || DEFAULT_PATHEXT).split(';').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : [''];
  const candidatesFor = (p) => {
    const out = [];
    const ext = path.extname(p).toLowerCase();
    if (platform !== 'win32' || (ext && exts.includes(ext))) out.push(p);
    if (platform === 'win32') for (const e of exts) out.push(p + e);
    return out;
  };
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const hasPathSep = /[\\/]/.test(token) || /^[A-Za-z]:/.test(token);
  if (hasPathSep) return candidatesFor(path.resolve(token)).some(isFile);
  const rawPath = String(env.PATH || env.Path || '');
  const sep = platform === 'win32' ? ';' : ':';
  const dirs = rawPath.split(sep).map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  for (const dir of dirs) {
    for (const name of candidatesFor(path.join(dir, token))) {
      if (isFile(name)) return true;
    }
  }
  return false;
}

export function pickUsableAgent(preferred, list = [], opts = {}) {
  const candidates = (Array.isArray(list) ? list : []).filter((a) => a && a.id);
  if (preferred && preferred.id && isCommandAvailable(preferred.cmd, opts)) return preferred;
  const opencode = candidates.find((a) => /opencode/i.test(`${a.id || ''} ${a.cmd || ''}`) && isCommandAvailable(a.cmd, opts));
  if (opencode) return opencode;
  const any = candidates.find((a) => isCommandAvailable(a.cmd, opts));
  if (any) return any;
  return preferred || candidates[0] || null;
}
