import fs from 'node:fs';
import path from 'node:path';
import { runGitRaw } from '../git-log.js';
import { US_RE, FEATURE_RE } from './us-detect.js';

// 监控状态文件：方案目录下记录「上次执行完成的时间戳 + 当时文档仓 HEAD」。
// 说明：本文件被 `.git/info/exclude` 排除，只作本机兜底；跨克隆的权威基准改用下方 OFFSET_FILE（入库）。
export const MONITOR_FILE = '.devflow-monitor.json';

// 文档仓里 git 跟踪的 offset 文件：记录「已处理到哪个提交」，即最新方案从哪个提交之后开始。
// 与 MONITOR_FILE 不同的是它随仓库提交/拉取，换克隆或换机器都能读到同一基准。
export const OFFSET_FILE = '.devflow-offset';

export async function docHeadOf(dir) {
  try {
    const out = await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 });
    return String(out || '').trim();
  } catch {
    return '';
  }
}

export function readMonitorState(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, MONITOR_FILE), 'utf8'));
  } catch {
    return null;
  }
}

export function writeMonitorState(dir, { now = new Date(), commit = '' } = {}) {
  if (!dir) return null;
  const at = now instanceof Date ? now : new Date(now);
  const state = {
    lastRunAt: at.toISOString(),
    lastRunMs: at.getTime(),
    lastCommit: String(commit || ''),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, MONITOR_FILE);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* best-effort */ }
  return state;
}

// 从路径解析方案引用：US.../ 或 F0001-特性/US.../
function usRefOfPath(rel) {
  const segs = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!segs.length) return '';
  if (US_RE.test(segs[0])) return segs[0];
  if (FEATURE_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) return `${segs[0]}/${segs[1]}`;
  return '';
}

// baseCommit..HEAD 之间发生变化的方案目录，按提交先后（旧→新）去重排序。
// 只返回仍然存在的方案目录；git 不可用/提交范围无效时抛错，由调用方回退。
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
    // void.done 是进展标记、plan-gate-failed.json 是门禁失败报告，都不算方案内容变更，避免写完又被扫描重复触发
    if (/(^|\/)(void\.done|plan-gate-failed\.json)$/i.test(line)) continue;
    const ref = usRefOfPath(line);
    if (!ref || seen.has(ref)) continue;
    if (!fs.existsSync(path.join(dir, ref))) continue;
    seen.add(ref);
    list.push(ref);
  }
  return list;
}

// 读取 offset：优先文档仓里 git 跟踪的 `.devflow-offset`；没有再回落到本机旧监控文件（迁移期兼容）。
// 返回值是提交哈希，取不到时为空串。
export function readOffset(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, OFFSET_FILE), 'utf8').trim();
    if (text) return text.split(/\s+/)[0];
  } catch { /* ignore */ }
  const legacy = readMonitorState(dir);
  return String(legacy?.lastCommit || '').trim();
}

// 写入 offset（单行提交哈希）。只写工作区文件，不提交；由 commitOffset 负责入库。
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
  } catch {
    return null;
  }
}

// 把 offset 文件提交进文档仓（只 add/commit 这一个文件），best-effort，不推送。
// 推送交给现有分支/PR 流程，避免直接推 master 与保护分支冲突。
export async function commitOffset(dir, { message = '' } = {}) {
  if (!dir) return { ok: false, error: 'no-dir' };
  const rel = OFFSET_FILE;
  try {
    const status = await runGitRaw(['-C', dir, 'status', '--porcelain', '--', rel], { timeout: 15000 });
    if (!String(status || '').trim()) return { ok: true, commit: '' };
    await runGitRaw(['-C', dir, 'add', '--', rel], { timeout: 15000 });
    const msg = String(message || '').trim() || 'chore(monitor): update offset';
    await runGitRaw(['-C', dir, 'commit', '-m', msg, '--', rel], { timeout: 30000 });
    const head = await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 });
    return { ok: true, commit: String(head || '').trim() };
  } catch (e) {
    return { ok: false, error: String((e && (e.code || e.message)) || e) };
  }
}

// 只 add/commit 指定单文件（best-effort，不推送）；内容无变化时不产生提交。
export async function commitFile(dir, { rel, message = '' } = {}) {
  if (!dir || !rel) return { ok: false, error: 'no-arg' };
  try {
    const status = await runGitRaw(['-C', dir, 'status', '--porcelain', '--', rel], { timeout: 15000 });
    if (!String(status || '').trim()) return { ok: true, commit: '' };
    await runGitRaw(['-C', dir, 'add', '--', rel], { timeout: 15000 });
    const msg = String(message || '').trim() || `chore: update ${rel}`;
    await runGitRaw(['-C', dir, 'commit', '-m', msg, '--', rel], { timeout: 30000 });
    const head = await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 });
    return { ok: true, commit: String(head || '').trim() };
  } catch (e) {
    return { ok: false, error: String((e && (e.code || e.message)) || e) };
  }
}

// 提交门禁失败报告（方案仓 US 目录下的 plan-gate-failed.json），best-effort、不直推 master。
export async function commitGateReport(dir, us, { message = '' } = {}) {
  const rel = `${String(us).replace(/\\/g, '/')}/plan-gate-failed.json`;
  return commitFile(dir, { rel, message: message || `chore(plan-gate): ${us} generation failed` });
}
