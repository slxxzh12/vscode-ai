import fs from 'node:fs';
import crypto from 'node:crypto';
import { buildResumeCommand, isOpencodeAgent } from './agent-resume.js';

// 账本 updatedAt 只在创建/退出/发现 agent 会话时更新；用户持续聊天时不变。
// 因此“最近使用过哪个会话”以会话日志 mtime 为准（10s 定时刷盘），再退回账本时间。
export function lastActiveAtOf(rec, ledger = null) {
  const logMtime = ledger && typeof ledger.logMtime === 'function' ? Number(ledger.logMtime(rec?.id)) || 0 : 0;
  const updatedAt = Number(rec?.updatedAt) || 0;
  const createdAt = Number(rec?.createdAt) || 0;
  return Math.max(logMtime, updatedAt, createdAt);
}

// 单条账本记录 → 重建会话：复用 id/createdAt、预填回滚、agent 注入续会话命令。
// 返回 { session, resumed }；resumed 仅在成功注入续会话命令时为 true。
export async function restoreRecord({
  ledger, sessionManager, agents = [], logger = console,
  rec, resumeDelayMs = 1500, exists = fs.existsSync,
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  isAgentSessionIdTaken = () => false, discover = null, nameFor = null, onRestored = null,
} = {}) {
  if (!rec || !rec.id) throw new Error('bad-record');
  if (rec.kind === 'workflow') throw new Error('workflow-skip');
  if (rec.cwd && !exists(rec.cwd)) {
    try { mkdir(rec.cwd); } catch { throw new Error('cwd-missing'); }
    if (!exists(rec.cwd)) throw new Error('cwd-missing');
  }
  let named = '';
  if (typeof nameFor === 'function') {
    try { named = String(nameFor(rec) || '').trim(); } catch { named = ''; }
  }
  const finalName = named || rec.name;
  const replay = ledger.readLog(rec.id);
  const session = await sessionManager.create({
    id: rec.id, name: finalName, projectId: rec.projectId, cwd: rec.cwd,
    kind: rec.kind, agentId: rec.agentId, agentCmd: rec.agentCmd,
    agentSessionId: rec.agentSessionId || null,
    cols: rec.cols, rows: rec.rows, createdAt: rec.createdAt,
    lastActiveAt: lastActiveAtOf(rec, ledger),
    replay: replay || null, env: rec.env || null,
  });
  sessionManager.markRestored(session.id);
  session.restoredAt = Date.now();
  if (rec.workflowDir) session.workflowDir = rec.workflowDir;
  if (rec.workflowId) session.workflowId = rec.workflowId;
  if (named && named !== rec.name) {
    try { ledger.upsert?.({ ...rec, name: named, updatedAt: Date.now() }); } catch { /* ignore */ }
  }
  const agent = rec.kind === 'agent' ? (agents.find((a) => a.id === rec.agentId) || null) : null;
  // 账本没记下 agentSessionId（发现失败/未及时发现）时现场补一次发现，尽量续回原对话而非重开
  let agentSessionId = typeof rec.agentSessionId === 'string' ? rec.agentSessionId : '';
  if (rec.kind === 'agent' && !agentSessionId && typeof discover === 'function') {
    try { agentSessionId = (await discover(rec)) || ''; } catch { agentSessionId = ''; }
    if (agentSessionId) {
      session.agentSessionId = agentSessionId;
      ledger.upsert?.({ ...rec, agentSessionId, updatedAt: Date.now() });
    }
  }
  let resumeCmd = rec.kind === 'agent' ? buildResumeCommand({ agent, agentSessionId }) : null;
  // 目标对话已被别的活跃会话占用：不抢，退化为原命令重开
  if (resumeCmd && agentSessionId && isAgentSessionIdTaken(agentSessionId, rec.id)) resumeCmd = null;
  const cmd = resumeCmd || (agent && agent.cmd) || rec.agentCmd || null;
  session.resumed = !!resumeCmd;
  const notifyRestored = () => {
    if (typeof onRestored !== 'function') return;
    Promise.resolve(onRestored({ session, rec, resumed: !!resumeCmd }))
      .catch((e) => logger?.warn?.('session restored hook failed', (e && e.message) || e));
  };
  if (cmd) {
    setTimeout(() => {
      sessionManager.write(session.id, `${cmd}\r`);
      notifyRestored();
    }, resumeDelayMs);
    logger?.info?.(`session restored with command: ${session.id}`);
  } else {
    logger?.info?.(`session restored: ${session.id}`);
    notifyRestored();
  }
  return { session, resumed: !!resumeCmd };
}

// 统一恢复入口：URL/历史点击/任务队列/启动恢复都走这里。
// rec 可以是账本记录；draft 用于任务队列这类「账本里还没有对应会话」的场景。
export async function restoreSession({
  ledger, sessionManager, agents = [], logger = console, resumeDelayMs = 1500, exists = fs.existsSync,
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  isAgentSessionIdTaken = () => false, findOwner = null, discover = null, resolveInfo = null,
  nameFor = null, onRestored = null, workflowDir = '', workflowId = '',
  id, name = '', projectId = null, draft = null, rec: providedRec = null,
} = {}) {
  if (!id) return { ok: false, reason: 'bad-session' };
  const live = sessionManager.get(id);
  if (live && live.state === 'running') return { ok: true, session: live, redirected: false, resumed: true };
  const rows = ledger.read().sessions || [];
  let rec = providedRec || rows.find((r) => r.id === id) || (draft ? { ...draft, id } : null);
  if (rec && (workflowDir || workflowId)) {
    rec = {
      ...rec,
      ...(workflowDir ? { workflowDir: String(workflowDir) } : {}),
      ...(workflowId ? { workflowId: String(workflowId) } : {}),
    };
  }
  // 旧账本记录可能没有 env（历史 normalize 丢弃）；恢复 agent 会话时补上 agent 数据目录等环境，
  // 否则新开 PTY 里 `nga/opencode --session` 会找不到会话。
  if (rec && rec.kind === 'agent' && rec.agentSessionId && typeof resolveInfo === 'function') {
    const agentObj = (agents || []).find((a) => a && a.id === rec.agentId) || null;
    if (agentObj) {
      try {
        const info = await resolveInfo({ agent: agentObj, agentSessionId: rec.agentSessionId });
        if (info && info.env && !rec.env) rec = { ...rec, env: info.env };
        if (info && !rec.cwd && info.cwd) rec = { ...rec, cwd: info.cwd };
        // opencode/nga 的历史会话已不存在（被清理/压缩）：不再 --session 续接，避免恢复后立刻报 Session not found
        if (!info && isOpencodeAgent(agentObj)) rec = { ...rec, agentSessionId: null };
      } catch { /* best-effort */ }
    }
  }
  if (!rec) {
    try {
      const session = await sessionManager.create({ id, name: name || id, projectId, kind: 'shell' });
      return { ok: true, session, recreated: true };
    } catch (e) {
      return { ok: false, reason: (e && e.message) || 'restore-failed' };
    }
  }
  if (draft && !rows.some((r) => r.id === id)) ledger.upsert?.(rec);
  if (rec.agentSessionId && typeof findOwner === 'function') {
    const owner = findOwner(rec.agentSessionId, id);
    if (owner) return { ok: true, session: owner, redirected: true, resumed: true };
  }
  try {
    const { session, resumed } = await restoreRecord({
      ledger, sessionManager, agents, logger, rec, resumeDelayMs, exists, mkdir, isAgentSessionIdTaken, discover, nameFor, onRestored,
    });
    return { ok: true, session, redirected: false, resumed };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'restore-failed' };
  }
}

// 按「agent 类型 + agent 会话 ID」恢复会话（用于 URL 深链、任务队列等没有 devflow 会话 ID 的场景）。
// 优先复用账本里同一 agentSessionId 的记录；否则用 resolveInfo 补齐 cwd/标题后建 draft 走统一恢复。
export async function restoreAgentSession({
  ledger, sessionManager, agents = [], logger = console, resumeDelayMs = 1500, exists = fs.existsSync,
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  isAgentSessionIdTaken = () => false, findOwner = null, discover = null, onRestored = null,
  agentId, agentSessionId, name = '', cwd = '', projectId = null,
  resolveInfo = null, restoreById = null, newId = null, now = Date.now,
} = {}) {
  const sid = String(agentSessionId || '').trim();
  if (!sid) return { ok: false, reason: 'no-session' };
  const agent = (agents || []).find((a) => a && a.id === agentId) || null;
  if (!agent) return { ok: false, reason: 'bad-agent' };
  const rows = ledger?.read?.().sessions || [];
  const existing = rows.find((r) => r && r.id && r.agentSessionId === sid);
  if (existing) {
    if (typeof restoreById === 'function') return restoreById(existing.id, { name: name || existing.name });
    return restoreSession({
      ledger, sessionManager, agents, logger, resumeDelayMs, exists, mkdir,
      isAgentSessionIdTaken, findOwner, discover, onRestored, id: existing.id, name: name || existing.name, rec: existing,
    });
  }
  if (typeof findOwner === 'function') {
    const owner = findOwner(sid, '');
    if (owner) return { ok: true, session: owner, redirected: true, resumed: true };
  }
  let info = {};
  if ((!cwd || !name) && typeof resolveInfo === 'function') {
    try { info = (await resolveInfo({ agent, agentSessionId: sid })) || {}; } catch { info = {}; }
  }
  const finalCwd = String(cwd || info.cwd || '').trim();
  if (!finalCwd) return { ok: false, reason: 'cwd-missing' };
  if (!exists(finalCwd)) {
    try { mkdir(finalCwd); } catch { return { ok: false, reason: 'cwd-missing' }; }
    if (!exists(finalCwd)) return { ok: false, reason: 'cwd-missing' };
  }
  const finalName = String(name || info.name || '').trim() || sid;
  const finalProjectId = projectId ?? info.projectId ?? null;
  const id = typeof newId === 'function' ? newId() : `s_${crypto.randomBytes(4).toString('hex')}`;
  const ts = now();
  const draft = {
    id, name: finalName, projectId: finalProjectId, cwd: finalCwd, kind: 'agent',
    agentId: agent.id, agentCmd: agent.cmd || 'opencode',
    createdAt: ts, updatedAt: ts, state: 'running', agentSessionId: sid,
    ...(info.env ? { env: info.env } : {}),
  };
  const r = await restoreSession({
    ledger, sessionManager, agents, logger, resumeDelayMs, exists, mkdir,
    isAgentSessionIdTaken, findOwner, discover, onRestored, id, name: finalName, draft, projectId: finalProjectId,
  });
  if (!r || !r.ok) {
    try { ledger?.upsert?.({ id, state: 'exited', updatedAt: now() }); } catch { /* best-effort */ }
    return r || { ok: false, reason: 'restore-failed' };
  }
  return r;
}

// 启动时最多自动恢复的会话数（按最近活跃时间取最新，默认 5）。其余标记为 exited，
// 需要时从历史里按需恢复，避免一次拉起几十个 Agent 把内存和 CPU 打满。
export const MAX_AUTO_RESTORE = 5;
// 超过这个时间没活跃过的会话不随启动自动恢复（久远历史只在历史面板里按需打开）。
export const MAX_AUTO_RESTORE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// 启动时按账本重建会话：逐条 restoreRecord，单条失败不阻断其它。
export async function restoreSessions({
  ledger, sessionManager, agents = [], logger = console, resumeDelayMs = 1500, exists = fs.existsSync,
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  discover = null, resolveInfo = null, nameFor = null, onRestored = null, maxRestore = MAX_AUTO_RESTORE, maxAgeMs = MAX_AUTO_RESTORE_AGE_MS,
  projectId = '', now = Date.now,
} = {}) {
  const raw = ledger.read().sessions || [];
  // 指定了当前选中目录时，只恢复该目录的会话；其它目录不自动拉起进程。
  const scoped = projectId ? raw.filter((r) => String(r?.projectId || '') === String(projectId)) : raw;
  // 按“最近活跃时间”（日志 mtime 优先）排序，确保恢复的是最近用的 3 个，
  // 而不是账本里 updatedAt 恰好比较新的那些。
  const activity = new Map(scoped.map((r) => [r.id, lastActiveAtOf(r, ledger)]));
  const records = [...scoped].sort((a, b) => (activity.get(b.id) || 0) - (activity.get(a.id) || 0));
  const limit = Number.isFinite(maxRestore) ? Math.max(0, Math.floor(maxRestore)) : Infinity;
  const ageLimit = Number.isFinite(maxAgeMs) ? Math.max(0, maxAgeMs) : Infinity;
  const result = { restored: 0, skipped: [], deferred: [] };
  const isAgentSessionIdTaken = (agentSessionId, exceptDevflowId) => {
    for (const row of records) {
      if (row.id === exceptDevflowId || !row.agentSessionId || row.agentSessionId !== agentSessionId) continue;
      const live = sessionManager.get(row.id);
      if (live && live.state === 'running') return true;
    }
    return false;
  };
  for (const rec of records) {
    if (!rec || !rec.id || rec.kind === 'workflow') continue;
    if (rec.state === 'exited') continue;   // 关闭的会话只留在账本供按需恢复，不随启动自动拉起
    if (rec.cwd && !exists(rec.cwd)) {
      try { mkdir(rec.cwd); } catch { result.skipped.push({ id: rec.id, reason: 'cwd-missing' }); continue; }
      if (!exists(rec.cwd)) { result.skipped.push({ id: rec.id, reason: 'cwd-missing' }); continue; }
    }
    const last = activity.get(rec.id) || 0;
    if (ageLimit !== Infinity && last > 0 && now() - last > ageLimit) {
      // 久远历史不自动拉起；标记 exited，后续需要时由用户在历史面板按需恢复
      result.deferred.push(rec.id);
      ledger.upsert?.({ id: rec.id, state: 'exited' });
      continue;
    }
    if (result.restored >= limit) {
      // 超出本次自动恢复上限：标记为 exited，避免一直显示 running 并在下次启动再次排队
      result.deferred.push(rec.id);
      ledger.upsert?.({ id: rec.id, state: 'exited' });
      continue;
    }
    try {
      const r = await restoreSession({
        ledger, sessionManager, agents, logger, resumeDelayMs, exists, mkdir,
        isAgentSessionIdTaken, discover, resolveInfo, nameFor, onRestored, id: rec.id, rec,
      });
      if (!r.ok) throw new Error(r.reason || 'restore-failed');
      result.restored += 1;
    } catch (e) {
      const reason = (e && e.message) || 'restore-failed';
      result.skipped.push({ id: rec.id, reason });
      logger?.warn?.('session restore failed', rec.id, reason);
    }
  }
  if (result.deferred.length) logger?.info?.(`session restore deferred: ${result.deferred.length} (max ${limit})`);
  return result;
}
