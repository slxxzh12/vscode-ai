import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '../session-manager.js';
import { makeFakePtyFactory } from './helpers/fake-pty.js';
import { restoreSessions, restoreRecord, restoreSession, restoreAgentSession } from '../session-restore.js';

function makeLedger(sessions, logs = {}) {
  return { read: () => ({ sessions }), readLog: (id) => logs[id] ?? null };
}
// 老用例用的是极小的合成时间戳；用真实 now 作为基准，避免被「久远会话不恢复」的年龄过滤误伤
const NOW = Date.now();
function rec(id, extra = {}) {
  return { id, name: `name-${id}`, projectId: 'p1', cwd: process.cwd(), kind: 'agent',
    agentId: 'opencode', agentCmd: 'opencode', agentSessionId: 'ses_1',
    cols: 80, rows: 24, createdAt: NOW - 2000, updatedAt: NOW - 1000, state: 'running', ...extra };
}

test('恢复：复用 id/cwd/name、预填回滚、agent 注入续会话命令', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_a', { createdAt: 100 }), rec('s_b', { createdAt: 200, agentSessionId: null })], { s_a: 'history-a\n' });
  const res = await restoreSessions({ ledger, sessionManager: sm, agents: [{ id: 'opencode', name: 'OpenCode', cmd: 'opencode' }], resumeDelayMs: 0 });
  assert.equal(res.restored, 2);
  assert.equal(sm.get('s_a').cwd, process.cwd());
  assert.equal(sm.get('s_a').name, 'name-s_a');
  assert.equal(sm.get('s_a').ring.content, 'history-a\n');
  assert.equal(sm.summary(sm.get('s_a')).restored, true);
  assert.equal(sm.summary(sm.get('s_a')).agentSessionId, 'ses_1');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('opencode --session ses_1\r'), true);   // s_a 续接
  assert.equal(instances[1].pty.writes.includes('opencode\r'), true);                   // s_b 无 id：退化重开 agent
});

test('恢复：opencode 历史会话不存在时不注入 --session；nameFor 覆盖展示名', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const recs = [rec('s_nga', { agentId: 'nga', agentCmd: 'nga', name: '钉钉会话 · c1', agentSessionId: 'ses_gone' })];
  const updates = [];
  const ledger = { read: () => ({ sessions: recs }), readLog: () => null, upsert: (e) => updates.push(e) };
  const res = await restoreSessions({
    ledger, sessionManager: sm, agents: [{ id: 'nga', name: 'nga', cmd: 'nga', resume: 'opencode' }],
    resumeDelayMs: 0, resolveInfo: async () => null,
    nameFor: (r) => (r.id === 's_nga' ? '微信会话 · 研发群' : ''),
  });
  assert.equal(res.restored, 1);
  assert.equal(sm.get('s_nga').name, '微信会话 · 研发群');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(!instances[0].pty.writes.some((w) => String(w).includes('--session ses_gone')), '不应续接已不存在的 opencode 会话');
  assert.ok(instances[0].pty.writes.some((w) => String(w) === 'nga\r'), '退化为原命令重开');
  assert.ok(updates.some((u) => u.id === 's_nga' && u.name === '微信会话 · 研发群'));
});

test('恢复：默认最多自动恢复 5 个（按 updatedAt 取最新），其余标记 exited', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const sessions = Array.from({ length: 10 }, (_, i) => rec(`s_${i + 1}`, { updatedAt: NOW + (i + 1) * 100 }));
  const updates = [];
  const ledger = { read: () => ({ sessions }), readLog: () => null, upsert: (e) => updates.push(e) };
  const res = await restoreSessions({ ledger, sessionManager: sm, agents: [], resumeDelayMs: 0, exists: () => true });
  assert.equal(res.restored, 5);
  assert.deepEqual(res.deferred.sort(), ['s_1', 's_2', 's_3', 's_4', 's_5']);
  for (let i = 6; i <= 10; i++) assert.notEqual(sm.get(`s_${i}`), null);
  for (let i = 1; i <= 5; i++) assert.equal(sm.get(`s_${i}`), null);
  assert.deepEqual(updates.map((u) => u.id).sort(), ['s_1', 's_2', 's_3', 's_4', 's_5']);
  assert.ok(updates.every((u) => u.state === 'exited'));
});

test('恢复：maxRestore 可覆盖默认上限', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_a'), rec('s_b'), rec('s_c'), rec('s_d')]);
  const res = await restoreSessions({ ledger, sessionManager: sm, agents: [], resumeDelayMs: 0, maxRestore: 2 });
  assert.equal(res.restored, 2);
  assert.equal(res.deferred.length, 2);
});

test('恢复：workflow 会话跳过；cwd 缺失时自动创建空目录再恢复', async (t) => {
  const missing = path.join(os.tmpdir(), `df-restore-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  t.after(() => { try { fs.rmSync(missing, { recursive: true, force: true }); } catch { /* ignore */ } });
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([
    rec('s_wf', { kind: 'workflow' }),
    rec('s_gone', { cwd: missing }),
  ]);
  const res = await restoreSessions({ ledger, sessionManager: sm, agents: [], resumeDelayMs: 0 });
  assert.equal(res.restored, 1);
  assert.equal(fs.existsSync(missing), true);
  assert.deepEqual(fs.readdirSync(missing), []);
  assert.equal(sm.get('s_gone').cwd, missing);
  assert.deepEqual(res.skipped, []);
});

test('恢复：单条失败不阻断其它', async () => {
  const instances = [];
  let n = 0;
  const sm = new SessionManager({ ptyFactory: async () => { if (n++ === 0) throw new Error('boom'); return makeFakePtyFactory(instances)({ cwd: process.cwd() }); } });
  const ledger = makeLedger([rec('s_1'), rec('s_2')]);
  const res = await restoreSessions({ ledger, sessionManager: sm, agents: [], resumeDelayMs: 0, exists: () => true });
  assert.equal(res.restored, 1);
  assert.deepEqual(res.skipped, [{ id: 's_1', reason: 'boom' }]);
});

test('恢复：state=exited 的记录跳过（关闭的会话不随启动自动拉起）', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_live'), rec('s_closed', { state: 'exited' })]);
  const res = await restoreSessions({ ledger, sessionManager: sm, agents: [], resumeDelayMs: 0 });
  assert.equal(res.restored, 1);
  assert.equal(sm.list().length, 1);
  assert.equal(sm.get('s_live') !== null, true);
  assert.equal(sm.get('s_closed'), null);
});

test('restoreRecord：可续会话注入续命令且 resumed=true', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_a')]);
  const out = await restoreRecord({ ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }], rec: rec('s_a'), resumeDelayMs: 0 });
  assert.equal(out.resumed, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('opencode --session ses_1\r'), true);
});

test('restoreRecord：agentSessionId 被占用时退化为原命令且 resumed=false', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_a')]);
  const out = await restoreRecord({
    ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }],
    rec: rec('s_a'), resumeDelayMs: 0, isAgentSessionIdTaken: () => true,
  });
  assert.equal(out.resumed, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('opencode\r'), true);
});

test('restoreRecord：无 agentSessionId 时现场 discover 并续接 + 回写账本', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const upserts = [];
  const ledger = {
    read: () => ({ sessions: [rec('s_a', { agentSessionId: null })] }),
    readLog: () => null,
    upsert: (e) => upserts.push(e),
  };
  const out = await restoreRecord({
    ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }],
    rec: rec('s_a', { agentSessionId: null }), resumeDelayMs: 0,
    discover: async () => 'ses_found',
  });
  assert.equal(out.resumed, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('opencode --session ses_found\r'), true);
  assert.equal(upserts.some((u) => u.id === 's_a' && u.agentSessionId === 'ses_found'), true);
});

test('restoreRecord：discover 找不到时退化为原命令', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_a', { agentSessionId: null })]);
  const out = await restoreRecord({
    ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }],
    rec: rec('s_a', { agentSessionId: null }), resumeDelayMs: 0,
    discover: async () => null,
  });
  assert.equal(out.resumed, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('opencode\r'), true);
});

test('restoreSessions：把 discover 透传给缺 id 的 agent 记录', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_x', { agentSessionId: null })]);
  const res = await restoreSessions({
    ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }],
    resumeDelayMs: 0, discover: async () => 'ses_z',
  });
  assert.equal(res.restored, 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('opencode --session ses_z\r'), true);
});

test('恢复：按会话日志 mtime 判断最近活跃（账本 updatedAt 过期时也能按活跃度取 3 个）', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const now = 10_000_000;
  // 账本 updatedAt：s_newer_created_idle 最“新”，但日志显示它早已不用；s_recent_used 账本时间很旧但刚刚用过
  const sessions = [
    rec('s_recent_used', { updatedAt: 100, createdAt: 100 }),
    rec('s_newer_created_idle', { updatedAt: 900, createdAt: 900 }),
    rec('s_second', { updatedAt: 200, createdAt: 200 }),
    rec('s_third', { updatedAt: 300, createdAt: 300 }),
  ];
  const mtimes = {
    s_recent_used: now - 1000,
    s_newer_created_idle: now - 500_000,
    s_second: now - 2000,
    s_third: now - 3000,
  };
  const ledger = { read: () => ({ sessions }), readLog: () => null, logMtime: (id) => mtimes[id] || 0, upsert: () => {} };
  const res = await restoreSessions({
    ledger, sessionManager: sm, agents: [], resumeDelayMs: 0, exists: () => true,
    now: () => now, maxAgeMs: Infinity, maxRestore: 3,
  });
  assert.equal(res.restored, 3);
  assert.notEqual(sm.get('s_recent_used'), null);
  assert.notEqual(sm.get('s_second'), null);
  assert.notEqual(sm.get('s_third'), null);
  assert.equal(sm.get('s_newer_created_idle'), null);
  // 恢复出来的会话保留“上次活跃时间”，供前端选最近活跃的那个
  assert.equal(sm.summary(sm.get('s_recent_used')).lastActiveAt, now - 1000);
});

test('恢复：久远会话超过 maxAgeMs 不自动恢复，并标记 exited', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const now = 10_000_000;
  const sessions = [
    rec('s_ancient', { updatedAt: now - 10_000, createdAt: now - 10_000 }),
    rec('s_fresh', { updatedAt: now - 1000, createdAt: now - 1000 }),
  ];
  const updates = [];
  const ledger = { read: () => ({ sessions }), readLog: () => null, logMtime: () => 0, upsert: (e) => updates.push(e) };
  const res = await restoreSessions({
    ledger, sessionManager: sm, agents: [], resumeDelayMs: 0, exists: () => true,
    now: () => now, maxAgeMs: 5000,
  });
  assert.equal(res.restored, 1);
  assert.notEqual(sm.get('s_fresh'), null);
  assert.equal(sm.get('s_ancient'), null);
  assert.ok(updates.some((u) => u.id === 's_ancient' && u.state === 'exited'));
});

test('恢复：指定 projectId 时只恢复该目录的会话，其它目录不动', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const sessions = [
    rec('s_p1_a', { projectId: 'p1', updatedAt: NOW - 100 }),
    rec('s_p2_a', { projectId: 'p2', updatedAt: NOW - 50 }),
    rec('s_p1_b', { projectId: 'p1', updatedAt: NOW - 10 }),
  ];
  const ledger = { read: () => ({ sessions }), readLog: () => null, logMtime: () => 0, upsert: () => {} };
  const res = await restoreSessions({
    ledger, sessionManager: sm, agents: [], resumeDelayMs: 0, exists: () => true, projectId: 'p1',
  });
  assert.equal(res.restored, 2);
  assert.notEqual(sm.get('s_p1_a'), null);
  assert.notEqual(sm.get('s_p1_b'), null);
  assert.equal(sm.get('s_p2_a'), null);
});

test('restoreSession：任务队列 draft 走统一恢复，codeagentcli 与 claudecode 同样 --resume', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const upserts = [];
  const ledger = { read: () => ({ sessions: [] }), readLog: () => null, upsert: (e) => upserts.push(e) };
  const draft = {
    name: 'job', projectId: null, cwd: process.cwd(), kind: 'agent',
    agentId: 'codeagentcli', agentCmd: 'codeagentcli', agentSessionId: 'u9',
    createdAt: Date.now(), updatedAt: Date.now(), state: 'running',
  };
  const out = await restoreSession({
    ledger, sessionManager: sm, agents: [{ id: 'codeagentcli', cmd: 'codeagentcli' }],
    id: 's_job', draft, resumeDelayMs: 0,
  });
  assert.equal(out.ok, true);
  assert.equal(out.resumed, true);
  assert.equal(upserts.some((u) => u.id === 's_job' && u.agentSessionId === 'u9'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('codeagentcli --resume u9\r'), true);
});

test('restoreAgentSession：按 agent+外部会话 ID 查信息并续接恢复（无账本记录）', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async (opts) => makeFakePtyFactory(instances)(opts) });
  const upserts = [];
  const ledger = { read: () => ({ sessions: [] }), readLog: () => null, upsert: (e) => upserts.push(e) };
  const seenInfo = [];
  const out = await restoreAgentSession({
    ledger, sessionManager: sm,
    agents: [{ id: 'nga', cmd: 'nga', resume: 'opencode' }],
    agentId: 'nga', agentSessionId: 'ses_ext1',
    resolveInfo: async (q) => { seenInfo.push(q); return { cwd: process.cwd(), name: '外部会话', projectId: 'p1', env: { XDG_DATA_HOME: 'C:/port-data/opencode-data' } }; },
    resumeDelayMs: 0, exists: () => true, now: () => 12345,
  });
  assert.equal(out.ok, true);
  assert.equal(out.resumed, true);
  assert.equal(seenInfo[0].agent.id, 'nga');
  assert.equal(seenInfo[0].agentSessionId, 'ses_ext1');
  assert.equal(upserts.some((u) => u.agentSessionId === 'ses_ext1' && u.name === '外部会话' && u.projectId === 'p1'), true);
  assert.deepEqual(instances[0].env, { XDG_DATA_HOME: 'C:/port-data/opencode-data' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.includes('nga --session ses_ext1\r'), true);
});

test('restoreSession：旧账本记录缺 env 时从 resolveInfo 补齐（避免 nga --session 找不到会话）', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async (opts) => makeFakePtyFactory(instances)(opts) });
  const legacy = rec('s_legacy', { agentSessionId: 'ses_old', agentId: 'nga', agentCmd: 'nga' });
  delete legacy.env;
  const ledger = makeLedger([legacy]);
  const out = await restoreSession({
    ledger, sessionManager: sm,
    agents: [{ id: 'nga', cmd: 'nga', resume: 'opencode' }],
    resolveInfo: async () => ({ cwd: process.cwd(), name: '旧会话', env: { XDG_DATA_HOME: 'C:/port/opencode-data' } }),
    resumeDelayMs: 0, exists: () => true, id: 's_legacy',
  });
  assert.equal(out.ok, true);
  assert.deepEqual(instances[0].env, { XDG_DATA_HOME: 'C:/port/opencode-data' });
});

test('restoreAgentSession：agent 不存在 / cwd 缺失返回明确 reason', async () => {
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory([])({ cwd: process.cwd() }) });
  const ledger = { read: () => ({ sessions: [] }), readLog: () => null, upsert: () => {} };
  const badAgent = await restoreAgentSession({ ledger, sessionManager: sm, agents: [], agentId: 'nope', agentSessionId: 'ses_1' });
  assert.deepEqual(badAgent, { ok: false, reason: 'bad-agent' });
  const noCwd = await restoreAgentSession({
    ledger, sessionManager: sm, agents: [{ id: 'nga', cmd: 'nga', resume: 'opencode' }],
    agentId: 'nga', agentSessionId: 'ses_1', resolveInfo: async () => null, exists: () => true,
  });
  assert.deepEqual(noCwd, { ok: false, reason: 'cwd-missing' });
});

test('restoreAgentSession：cwd 目录缺失时自动创建后再恢复', async (t) => {
  const missing = path.join(os.tmpdir(), `df-restore-agent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  t.after(() => { try { fs.rmSync(missing, { recursive: true, force: true }); } catch { /* ignore */ } });
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async (opts) => makeFakePtyFactory(instances)(opts) });
  const ledger = { read: () => ({ sessions: [] }), readLog: () => null, upsert: () => {} };
  const out = await restoreAgentSession({
    ledger, sessionManager: sm, agents: [{ id: 'nga', cmd: 'nga', resume: 'opencode' }],
    agentId: 'nga', agentSessionId: 'ses_missing_dir',
    resolveInfo: async () => ({ cwd: missing, name: '缺失目录会话' }),
    resumeDelayMs: 0,
  });
  assert.equal(out.ok, true);
  assert.equal(out.session.cwd, missing);
  assert.equal(fs.existsSync(missing), true);
  assert.deepEqual(fs.readdirSync(missing), []);
});

test('restoreAgentSession：账本已有同 agentSessionId 记录时复用其 devflow 会话', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const existing = rec('s_exist', { agentSessionId: 'ses_dup' });
  const ledger = makeLedger([existing]);
  const out = await restoreAgentSession({
    ledger, sessionManager: sm,
    agents: [{ id: 'opencode', cmd: 'opencode' }],
    agentId: 'opencode', agentSessionId: 'ses_dup', resumeDelayMs: 0, exists: () => true,
  });
  assert.equal(out.ok, true);
  assert.equal(out.session.id, 's_exist');
  assert.equal(out.resumed, true);
});

test('恢复：会话挂钩的工作流信息带到恢复后的会话，并在续命令写入后回调 onRestored', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_wf', { workflowDir: '/wf/root', workflowId: '100_demo' })]);
  const hooks = [];
  const res = await restoreSessions({
    ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }],
    resumeDelayMs: 0,
    onRestored: (info) => hooks.push(info),
  });
  assert.equal(res.restored, 1);
  const session = sm.get('s_wf');
  assert.equal(session.workflowDir, '/wf/root');
  assert.equal(session.workflowId, '100_demo');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].session.id, 's_wf');
  assert.equal(hooks[0].rec.workflowId, '100_demo');
  assert.ok(instances[0].pty.writes.includes('opencode --session ses_1\r'));
});

test('restoreSession：显式传入 workflowDir/workflowId 时覆盖到会话与回调', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const ledger = makeLedger([rec('s_job')]);
  const hooks = [];
  const out = await restoreSession({
    ledger, sessionManager: sm, agents: [{ id: 'opencode', cmd: 'opencode' }],
    id: 's_job', resumeDelayMs: 0, onRestored: (info) => hooks.push(info),
    workflowDir: '/wf/job-root', workflowId: '100_job',
  });
  assert.equal(out.ok, true);
  assert.equal(out.session.workflowDir, '/wf/job-root');
  assert.equal(out.session.workflowId, '100_job');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].rec.workflowDir, '/wf/job-root');
});
