import fs from 'node:fs';
import path from 'node:path';
import { runGitRaw } from '../git-log.js';
import { US_RE, FEATURE_RE } from '../pipeline/us-detect.js';

export const OFFSET_FILE = '.devflow-offset';
export const MONITOR_FILE = '.devflow-monitor.json';

export function usRefOfPath(rel) {
  const segs = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!segs.length) return '';
  if (US_RE.test(segs[0])) return segs[0];
  if (FEATURE_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) return `${segs[0]}/${segs[1]}`;
  return '';
}

export async function docHead(dir) {
  try { return String(await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 }) || '').trim(); }
  catch { return ''; }
}

export async function docAuthorOf(dir, us) {
  try {
    const out = String(await runGitRaw(['-C', dir, 'log', '-1', '--format=%an%x01%ae', '--', us], { timeout: 15000 }) || '').trim();
    if (!out) return { name: '', email: '' };
    const [name, email] = out.split('\u0001');
    return { name: String(name || '').trim(), email: String(email || '').trim() };
  } catch { return { name: '', email: '' }; }
}

export async function changedUsSince(dir, baseCommit) {
  if (!baseCommit) return [];
  const out = await runGitRaw(
    ['-C', dir, '-c', 'core.quotepath=false', 'log', '--reverse', '--relative', '--name-only', '--pretty=format:__C__', `${baseCommit}..HEAD`, '--', '.'],
    { timeout: 30000 },
  );
  const seen = new Set();
  const list = [];
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === '__C__') continue;
    if (/(^|\/)(void\.done|doc-gate-failed\.json)$/i.test(line)) continue;
    const ref = usRefOfPath(line);
    if (!ref || seen.has(ref)) continue;
    if (!fs.existsSync(path.join(dir, ref))) continue;
    seen.add(ref);
    list.push(ref);
  }
  return list;
}

export function readOffset(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, OFFSET_FILE), 'utf8').trim();
    if (text) return text.split(/\s+/)[0];
  } catch { /* ignore */ }
  try {
    const legacy = JSON.parse(fs.readFileSync(path.join(dir, MONITOR_FILE), 'utf8'));
    return String(legacy?.lastCommit || '').trim();
  } catch { return ''; }
}

export function writeOffset(dir, commit) {
  const value = String(commit || '').trim();
  if (!dir || !value) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, OFFSET_FILE);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, `${value}\n`, 'utf8');
    fs.renameSync(tmp, file);
    return value;
  } catch { return null; }
}

export async function commitOffset(dir, { message = '' } = {}) {
  if (!dir) return { ok: false, error: 'no-dir' };
  try {
    const status = String(await runGitRaw(['-C', dir, 'status', '--porcelain', '--', OFFSET_FILE], { timeout: 15000 }) || '').trim();
    if (!status) return { ok: true, commit: '' };
    await runGitRaw(['-C', dir, 'add', '--', OFFSET_FILE], { timeout: 15000 });
    await runGitRaw(['-C', dir, 'commit', '-m', String(message || 'chore(monitor): update offset'), '--', OFFSET_FILE], { timeout: 30000 });
    const head = String(await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 }) || '').trim();
    return { ok: true, commit: head };
  } catch (e) { return { ok: false, error: String((e && (e.code || e.message)) || e) }; }
}
