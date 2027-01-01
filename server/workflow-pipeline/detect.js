import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

function validYmd(ymd) {
  const m = String(ymd || '').match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// 从方案目录名解析日期（YYYYMMDD）；旧 YYYY 年份按 YYYY0101
export function parseUsDate(name) {
  const seg = String(name || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const m = seg.match(/^US\d{6}-(\d{8}|\d{4})-/i);
  if (!m) return '';
  const raw = m[1];
  const ymd = raw.length === 8 ? raw : `${raw}0101`;
  return validYmd(ymd) ? ymd : '';
}

export function startDateDigits(raw) {
  const s = String(raw ?? '').trim();
  // 兼容带时分秒的完整时间（如 2026-12-28 10:30:26），按日期部分参与方案目录比较
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{1,2}:\d{1,2}(?::\d{1,2})?)?$/)
    || s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return '';
  const ymd = `${m[1]}${m[2]}${m[3]}`;
  return validYmd(ymd) ? ymd : '';
}

// 带时分秒的开始时间（YYYY-MM-DD HH:mm:ss）转本地时间戳：用于按方案实际更新时间精确过滤
export function parseStartTimestampMs(raw) {
  const s = String(raw ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6] ?? '0');
  if (!validYmd(`${m[1]}${m[2]}${m[3]}`)) return null;
  if (!(hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59 && ss >= 0 && ss <= 59)) return null;
  return new Date(y, mo - 1, d, hh, mi, ss, 0).getTime();
}

function newestMtimeMs(dir) {
  let max = 0;
  const skip = new Set(['.git', 'node_modules', 'void.done', 'void.doing']);
  const stack = [dir];
  let count = 0;
  while (stack.length && count < 20000) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (!e.isFile()) continue;
      count += 1;
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs > max) max = st.mtimeMs;
      } catch { /* ignore */ }
    }
  }
  if (!max) {
    try { max = fs.statSync(dir).mtimeMs; } catch { max = 0; }
  }
  return max;
}

// 方案最近更新时间：优先 git 最近一次触及该方案目录的提交时间，非 git 仓库回退文件最新 mtime
export function planUpdatedAtMs(solutionDir, us) {
  try {
    const out = execFileSync('git', ['-C', solutionDir, 'log', '-1', '--format=%ct', '--', us], {
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000,
    }).toString().trim();
    const sec = Number((out.split(/\r?\n/)[0] || '').trim());
    if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  } catch { /* fall through to fs mtime */ }
  return newestMtimeMs(path.join(solutionDir, us));
}

export function hasDoneSuccess(usDir) {
  try {
    const txt = fs.readFileSync(path.join(usDir, 'void.done'), 'utf8');
    return txt.split(/\r?\n/).some((line) => /^[ \t]*status[ \t]*=[ \t]*success[ \t]*$/i.test(line));
  } catch { return false; }
}

export function hasDoing(usDir) {
  try { return fs.existsSync(path.join(usDir, 'void.doing')); } catch { return false; }
}

// void.done 记录的完成时间：优先 updatedAt 字段，缺失时回退标记文件 mtime。
export function doneUpdatedAtMs(usDir) {
  try {
    const txt = fs.readFileSync(path.join(usDir, 'void.done'), 'utf8');
    const m = txt.match(/^[ \t]*updatedAt[ \t]*=[ \t]*(.+)$/im);
    if (m) {
      const t = Date.parse(m[1].trim());
      if (Number.isFinite(t) && t > 0) return t;
    }
  } catch { /* fall through */ }
  try { return fs.statSync(path.join(usDir, 'void.done')).mtimeMs; } catch { return 0; }
}

// 方案是否在成功完成（void.done status=success）之后又有更新；有更新则应重新触发代码生成与自验证。
export function planUpdatedAfterDone(solutionDir, us) {
  const usDir = path.join(solutionDir, us);
  if (!hasDoneSuccess(usDir)) return true;
  const doneAt = doneUpdatedAtMs(usDir);
  const planAt = planUpdatedAtMs(solutionDir, us);
  return !!(planAt && doneAt && planAt > doneAt);
}

// 给「早于检测开始时间、可以跳过」的方案写 void.done 标记（已存在或进行中的不覆盖）
export function writeSkippedDone(usDir, us, startDate = '') {
  try {
    if (!usDir) return false;
    const done = path.join(usDir, 'void.done');
    if (fs.existsSync(done)) return false;
    if (hasDoing(usDir)) return false;
    fs.mkdirSync(usDir, { recursive: true });
    const lines = [
      '# void.done - plan progress marker (auto-generated, do not edit)',
      `us=${String(us || '')}`,
      'status=success',
      'error=',
      'skipped=true',
      'reason=before-detect-start',
      `detectStartDate=${String(startDate || '')}`,
      `updatedAt=${new Date().toISOString()}`,
    ];
    fs.writeFileSync(done, lines.join('\n') + '\n', 'utf8');
    return true;
  } catch { return false; }
}

export function listSolutionDirs(solutionDir) {
  let entries;
  try { entries = fs.readdirSync(solutionDir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (US_RE.test(e.name)) { out.push(e.name); continue; }
    if (!FEATURE_RE.test(e.name)) continue;
    let children;
    try { children = fs.readdirSync(path.join(solutionDir, e.name), { withFileTypes: true }); } catch { continue; }
    for (const c of children) {
      if (c.isDirectory() && US_RE.test(c.name)) out.push(`${e.name}/${c.name}`);
    }
  }
  return out.sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

// 执行失败自动重试上限（entries 的 attempts 含首次执行）与冷却时间，避免每 15s 无限重试。
export const MAX_AUTO_ATTEMPTS = 3;
export const AUTO_RETRY_COOLDOWN_MS = 60 * 1000;

// failed 项是否允许自动重试：达到尝试上限 / 门禁阻塞 / 短冷却期内不再自动重试（仍需手动点重试）。
export function isAutoRetryableFailure(item, now = Date.now()) {
  if (!item || item.status !== 'failed') return false;
  if (item.gateBlocked === true) return false;
  const err = String(item.error || '');
  if (/^doc-gate:/i.test(err)) return false;
  const attempts = Number(item.attempts) || 0;
  if (attempts >= MAX_AUTO_ATTEMPTS) return false;
  const last = Number(item.finishedAt || item.lastRunAt || 0);
  if (last && now - last < AUTO_RETRY_COOLDOWN_MS) return false;
  return true;
}

// 按检测开始时间与完成/执行状态筛选需要入队的方案
export function selectScanTargets({ solutionDir, startDate, stateItems = {}, now = Date.now(), markSkipped = false } = {}) {
  const start = startDateDigits(startDate);
  if (!start || !solutionDir) return [];
  const startMs = parseStartTimestampMs(startDate);
  const out = [];
  for (const us of listSolutionDirs(solutionDir)) {
    if (startMs !== null) {
      // 精确到时分秒：按方案实际最近更新时间过滤（不早于该时间点）
      const updated = planUpdatedAtMs(solutionDir, us);
      if (!updated || updated < startMs) {
        if (markSkipped && updated && updated < startMs) writeSkippedDone(path.join(solutionDir, us), us, startDate);
        continue;
      }
    } else {
      // 仅日期：按方案目录名日期过滤（含当天）
      const date = parseUsDate(us);
      if (!date || date < start) {
        if (markSkipped && date && date < start) writeSkippedDone(path.join(solutionDir, us), us, startDate);
        continue;
      }
    }
    if (hasDoing(path.join(solutionDir, us))) continue;
    if (hasDoneSuccess(path.join(solutionDir, us)) && !planUpdatedAfterDone(solutionDir, us)) continue;
    const item = stateItems?.[us];
    const status = item?.status;
    if (status === 'pending' || status === 'running') continue;
    if (status === 'failed' && !isAutoRetryableFailure(item, now)) continue;
    out.push(us);
  }
  return out;
}

export async function docHead(dir) {
  try { return String(await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 }) || '').trim(); }
  catch { return ''; }
}

export async function docAuthorOf(dir, us) {
  try {
    const out = String(await runGitRaw(['-C', dir, 'log', '--all', '-1', '--format=%an%x01%ae', '--', us], { timeout: 15000 }) || '').trim();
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
    if (/(^|\/)(void\.done|void\.doing|doc-gate-failed\.json)$/i.test(line)) continue;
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
