import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../session-manager.js';
import { WorkflowRunner } from '../workflow-runner.js';
import { makeFakePtyFactory } from './helpers/fake-pty.js';
import { stepGuard, workflowDirHint } from '../workflow-guard.js';

const WFS = [{
  id: 'w1', name: 'W1', steps: [
    { id: 's1', advance: 'auto', cmd: 'npm run build' },
    { id: 's2', advance: 'auto', cmd: 'echo deploy' },
    { id: 's3', advance: 'manual', cmd: 'pm2 restart app', hint: '确认后下一步' },
  ],
}];

async function makeRunner() {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'T' });
  const runner = new WorkflowRunner({ sessionManager: sm, workflows: WFS });
  return { sm, instances, session, runner };
}

test('auto 步注入含 OSC 标记的命令', async () => {
  const { session, runner, instances } = await makeRunner();
  const res = runner.start('w1', session.id);
  assert.equal(res.ok, true);
  const first = instances[0].pty.writes[0];
  assert.ok(first.startsWith('npm run build; printf'));
  assert.ok(first.includes('dfdone;'));
  runner.stopAll();
});

test('auto 标记匹配后自动进入下一条', async () => {
  const { session, runner, instances } = await makeRunner();
  const res = runner.start('w1', session.id);
  const run = res.run;
  assert.equal(run.snapshot().steps[0].status, 'running');
  const marker = `\x1b]777;dfdone;${run.runId}_0\x07`;
  instances[0].pty.__emitData('build ok\n' + marker);
  assert.equal(run.snapshot().steps[0].status, 'done');
  assert.equal(run.snapshot().steps[1].status, 'running');
  assert.equal(instances[0].pty.writes.length, 2);
  runner.stopAll();
});

test('manual 步注入后暂停，advance() 注入下一条', async () => {
  const { session, runner, instances } = await makeRunner();
  const res = runner.start('w1', session.id);
  const run = res.run;
  const m1 = `\x1b]777;dfdone;${run.runId}_0\x07`;
  instances[0].pty.__emitData(m1);
  const m2 = `\x1b]777;dfdone;${run.runId}_1\x07`;
  instances[0].pty.__emitData(m2);
  assert.equal(run.snapshot().status, 'paused');
  assert.equal(run.snapshot().steps[2].status, 'manual');
  const writesBefore = instances[0].pty.writes.length;
  run.advance();
  assert.equal(run.snapshot().steps[2].status, 'done');
  assert.equal(run.snapshot().status, 'done');
  assert.equal(instances[0].pty.writes.length, writesBefore);
  runner.stopAll();
});

test('整个 auto 跑完自动 done', async () => {
  const W = [{ id: 'a', name: 'A', steps: [{ id: 'x', advance: 'auto', cmd: 'ls' }] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({});
  const runner = new WorkflowRunner({ sessionManager: sm, workflows: W });
  const res = runner.start('a', session.id);
  const run = res.run;
  instances[0].pty.__emitData(`\x1b]777;dfdone;${run.runId}_0\x07`);
  assert.equal(run.snapshot().status, 'done');
  runner.stopAll();
});

test('会话不存在返回 not-found', async () => {
  const { runner } = await makeRunner();
  const res = runner.start('w1', 'ghost');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'not-found');
});

test('会话已退出返回 session-not-running', async () => {
  const { session, runner, instances } = await makeRunner();
  instances[0].pty.__emitExit(0);
  const res = runner.start('w1', session.id);
  assert.equal(res.code, 'session-not-running');
});

test('同会话并发运行第二次返回 busy', async () => {
  const { session, runner } = await makeRunner();
  assert.equal(runner.start('w1', session.id).ok, true);
  const res2 = runner.start('w1', session.id);
  assert.equal(res2.code, 'busy');
  runner.stopAll();
});

test('abort 停止并清理', async () => {
  const { session, runner } = await makeRunner();
  const res = runner.start('w1', session.id);
  res.run.abort();
  assert.equal(res.run.snapshot().status, 'aborted');
  assert.equal(runner.get(res.run.runId), null);
});

test('run 期间会话退出 → run 中止为 aborted', async () => {
  const { session, runner, instances } = await makeRunner();
  const res = runner.start('w1', session.id);
  instances[0].pty.__emitExit(130);
  assert.equal(res.run.snapshot().status, 'aborted');
  runner.stopAll();
});

test('标记跨 chunk 分片也能匹配', async () => {
  const { session, runner, instances } = await makeRunner();
  const res = runner.start('w1', session.id);
  const run = res.run;
  const marker = `\x1b]777;dfdone;${run.runId}_0\x07`;
  const a = marker.slice(0, 5);
  const b = marker.slice(5);
  instances[0].pty.__emitData(a);
  assert.equal(run.snapshot().steps[0].status, 'running');
  instances[0].pty.__emitData(b);
  assert.equal(run.snapshot().steps[0].status, 'done');
  runner.stopAll();
});

test('运行中被 kill 会话 → run 中止为 aborted', async () => {
  const { sm, session, runner } = await makeRunner();
  const res = runner.start('w1', session.id);
  assert.equal(res.run.snapshot().status, 'running');
  sm.kill(session.id);
  assert.equal(res.run.snapshot().status, 'aborted');
  assert.equal(res.run.snapshot().errorMessage, 'session removed');
});

test('force advance 可越过卡住的 auto 步', async () => {
  const { session, runner } = await makeRunner();
  const res = runner.start('w1', session.id);
  const run = res.run;
  assert.equal(run.snapshot().steps[0].status, 'running');
  run.advance();                       // 未等到标记，用户强推
  assert.equal(run.snapshot().steps[0].status, 'done');
  assert.equal(run.snapshot().steps[1].status, 'running');
  runner.stopAll();
});

const GWFS = [{
  id: 'gw', label: 'GW', stages: [
    { id: 'a', label: 'A', group: 'G1', prompts: ['p-a0', 'p-a1'] },
    { id: 'b', label: 'B', group: 'G1', prompts: ['p-b0'] },
    { id: 'c', label: 'C', group: 'G2', prompts: ['p-c0'] },
  ],
}];

async function makeGroupRunner({ stepTimeoutMs = 30 * 60 * 1000 } = {}) {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'G' });
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => GWFS,
    stepTimeoutMs,
    doneMarker: (token) => `DONE>${token}`,
  });
  return { sm, instances, session, runner };
}

test('startGroup 展开分组并把完成指令追加到首个提示词', async () => {
  const { session, runner, instances } = await makeGroupRunner();
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  assert.equal(res.ok, true);
  const snap = res.run.snapshot();
  assert.equal(snap.groupName, 'G1');
  assert.deepEqual(snap.steps.map((s) => s.id), ['a#0', 'a#1', 'b#0']);
  assert.equal(snap.steps[0].status, 'running');
  assert.equal(instances[0].pty.writes.length, 1);
  const write = instances[0].pty.writes[0];
  assert.ok(write.startsWith(stepGuard()));
  assert.ok(write.includes('p-a0'));
  assert.ok(write.includes(`DONE>DF_DONE:${res.run.runId}:0`));
  runner.stopAll();
});

test('第一步提示词前置分步确认约定，后续步骤不注入', async () => {
  const W = [{ id: 'g', label: 'G', stages: [
    { id: 's', label: 'S', group: 'G1', prompts: ['p0', 'p1'] },
  ] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'GUARD' });
  const runner = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => W, doneMarker: (t) => `DONE>${t}` });
  const res = runner.startAll({ workflowId: 'g', sessionId: session.id });
  const { runId } = res.run;
  assert.ok(instances[0].pty.writes[0].startsWith(stepGuard()));
  assert.ok(instances[0].pty.writes[0].includes('p0'));
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);
  assert.ok(!instances[0].pty.writes[1].startsWith(stepGuard()));
  assert.ok(instances[0].pty.writes[1].startsWith('p1'));
  runner.stopAll();
});

test('工作流有 dir 时首步最前面注入工作流目录与工作目录提示，后续步骤不重复', async () => {
  const W = [{ id: 'g', label: 'G', dir: '/wf/100_demo', stages: [
    { id: 's', label: 'S', group: 'G1', prompts: ['p0', 'p1'] },
  ] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'DIR', cwd: process.cwd() });
  const runner = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => W, doneMarker: (t) => `DONE>${t}` });
  const res = runner.startAll({ workflowId: 'g', sessionId: session.id });
  const { runId } = res.run;
  const hint = workflowDirHint('/wf/100_demo', session.cwd);
  assert.ok(hint.includes('/wf/100_demo'));
  assert.ok(hint.includes(session.cwd));
  assert.ok(instances[0].pty.writes[0].startsWith(hint));
  assert.ok(instances[0].pty.writes[0].includes(stepGuard()));
  assert.ok(instances[0].pty.writes[0].includes('p0'));
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);
  assert.ok(!instances[0].pty.writes[1].includes(hint));
  assert.ok(instances[0].pty.writes[1].startsWith('p1'));
  runner.stopAll();
});

test('匹配 token 后组内自动串行，组末 paused 且不清理', async () => {
  const { session, runner, instances } = await makeGroupRunner();
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  const { runId } = res.run;
  instances[0].pty.__emitData(`DF_DONE:${runId}:0`);
  assert.equal(res.run.snapshot().steps[0].status, 'done');
  assert.equal(res.run.snapshot().steps[1].status, 'running');
  assert.equal(instances[0].pty.writes.length, 2);
  instances[0].pty.__emitData(`DF_DONE:${runId}:1`);
  instances[0].pty.__emitData(`DF_DONE:${runId}:2`);
  assert.equal(res.run.snapshot().status, 'paused');
  assert.ok(res.run.snapshot().steps.every((s) => s.status === 'done'));
  assert.equal(runner.get(runId), res.run);   // paused 不清理，供回退
  runner.stopAll();
});

// 模拟会回显输入的 TUI（opencode）：写入什么就把什么画回输出流。
// 回归：完成指令里若含连续 token，会被自己的回显误命中而抢跑，整组提示词一次灌进去。
function makeEchoPtyFactory(instances) {
  return () => {
    const handlers = { data: [], exit: [] };
    const pty = {
      pid: 1, shell: 'unix', writes: [],
      onData(cb) { handlers.data.push(cb); },
      onExit(cb) { handlers.exit.push(cb); },
      write(s) {
        s = String(s);
        pty.writes.push(s);
        for (const cb of handlers.data.slice()) cb(s);
      },
      resize() {}, kill() {},
      __emitData(c) { for (const cb of handlers.data.slice()) cb(String(c)); },
    };
    instances.push({ pty });
    return pty;
  };
}

test('prompt 步完成指令不含连续 token：TUI 回显不会误判（回归）', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeEchoPtyFactory(instances)() });
  const session = await sm.create({ name: 'E' });
  // 与生产一致的「拆段」指令：三段拼接起来才是 token，发送文本里没有连续 token
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => GWFS,
    doneMarker: (token, { runId, index }) => `JOIN "DF_DONE:", "${runId}", ":${index}"`,
  });
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  const { runId } = res.run;
  const write = instances[0].pty.writes[0];
  assert.ok(!write.includes(`DF_DONE:${runId}:0`));            // 发送文本里没有连续 token
  assert.equal(instances[0].pty.writes.length, 1);             // 回显没有触发抢跑
  assert.equal(res.run.snapshot().steps[0].status, 'running');
  instances[0].pty.__emitData(`DF_DONE:${runId}:0`);           // Agent 真正回答后正常推进
  assert.equal(res.run.snapshot().steps[0].status, 'done');
  assert.equal(instances[0].pty.writes.length, 2);
  runner.stopAll();
});

test('空分组直接 paused 且不写入', async () => {
  const EMPTY = [{ id: 'e', label: 'E', stages: [{ id: 'empty', label: 'X', group: 'G', prompts: [] }] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({});
  const runner = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => EMPTY });
  const res = runner.startGroup({ workflowId: 'e', groupAnchor: 'empty', sessionId: session.id });
  assert.equal(res.ok, true);
  assert.equal(res.run.snapshot().status, 'paused');
  assert.equal(instances[0].pty.writes.length, 0);
  runner.stopAll();
});

test('startGroup 未知分组返回 not-found', async () => {
  const { session, runner } = await makeGroupRunner();
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'ghost', sessionId: session.id });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'not-found');
});

test('超时未完成 → 该步 error、run failed', async () => {
  const { session, runner } = await makeGroupRunner({ stepTimeoutMs: 20 });
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  await new Promise((r) => setTimeout(r, 50));
  const snap = res.run.snapshot();
  assert.equal(snap.status, 'failed');
  assert.equal(snap.steps[0].status, 'error');
  assert.equal(snap.errorMessage, 'step timeout');
  runner.stopAll();
});

test('会话退出 → run failed 且该步 error', async () => {
  const { session, runner, instances } = await makeGroupRunner();
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  instances[0].pty.__emitExit(1);
  assert.equal(res.run.snapshot().status, 'failed');
  assert.equal(res.run.snapshot().steps[0].status, 'error');
  runner.stopAll();
});

test('rollback 重置目标步及之后并从该步重跑', async () => {
  const { session, runner, instances } = await makeGroupRunner();
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  const { runId } = res.run;
  instances[0].pty.__emitData(`DF_DONE:${runId}:0`);
  instances[0].pty.__emitData(`DF_DONE:${runId}:1`);
  instances[0].pty.__emitData(`DF_DONE:${runId}:2`);
  const writesBefore = instances[0].pty.writes.length;
  const ok = runner.rollback(runId, 'a#1');
  assert.equal(ok, true);
  const snap = res.run.snapshot();
  assert.equal(snap.status, 'running');
  assert.equal(snap.steps[0].status, 'done');       // 回退点之前不受影响
  assert.equal(snap.steps[1].status, 'running');    // 从回退点重跑
  assert.equal(snap.steps[2].status, 'waiting');
  assert.equal(instances[0].pty.writes.length, writesBefore + 1);
  assert.ok(instances[0].pty.writes[writesBefore].startsWith('p-a1'));
  runner.stopAll();
});

test('rollback 未知 stepId 返回 false', async () => {
  const { session, runner } = await makeGroupRunner();
  const res = runner.startGroup({ workflowId: 'gw', groupAnchor: 'a', sessionId: session.id });
  assert.equal(runner.rollback(res.run.runId, 'nope#9'), false);
  runner.stopAll();
});

const ALLWFS = [{
  id: 'all', label: 'ALL', stages: [
    { id: 's1', label: 'S1', group: 'G1', prompts: ['p-1'] },
    { id: 's2', label: 'S2', group: 'G2', prompts: ['p-2', 'p-3'] },
  ],
}];

async function makeAllRunner() {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'ALL' });
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => ALLWFS,
    doneMarker: (token) => `DONE>${token}`,
  });
  return { sm, instances, session, runner };
}

test('startAll 展开全部 stage 并全自动跑到 done', async () => {
  const { session, runner, instances } = await makeAllRunner();
  const res = runner.startAll({ workflowId: 'all', sessionId: session.id });
  assert.equal(res.ok, true);
  const snap = res.run.snapshot();
  assert.deepEqual(snap.steps.map((s) => s.id), ['s1#0', 's2#0', 's2#1']);
  assert.equal(snap.groupName, 'ALL');
  assert.equal(snap.steps[0].status, 'running');
  const { runId } = res.run;
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);
  assert.equal(res.run.snapshot().steps[1].status, 'running');
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:1`);
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:2`);
  assert.equal(res.run.snapshot().status, 'done');
  assert.ok(res.run.snapshot().steps.every((s) => s.status === 'done'));
  assert.equal(runner.get(runId), null);
  runner.stopAll();
});

test('prompt 步长时间无输出时定期发送心跳提示词并提醒完成标记，完成后自动下一步', async () => {
  const W = [{ id: 'hb', label: 'HB', stages: [
    { id: 'a', label: 'A', group: '', prompts: ['p-a'] },
    { id: 'b', label: 'B', group: '', prompts: ['p-b'] },
  ] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({});
  const runner = new WorkflowRunner({
    sessionManager: sm, getWorkflows: () => W, heartbeatMs: 60,
    doneMarker: (token) => `DONE>${token}`,
  });
  const res = runner.startAll({ workflowId: 'hb', sessionId: session.id });
  const { runId } = res.run;
  await new Promise((r) => setTimeout(r, 180));
  const writes = instances[0].pty.writes;
  assert.ok(writes.length >= 2, '应发送心跳提示词');
  assert.ok(writes[1].includes('DONE>'), '心跳应提醒输出完成标记');
  const beforeDone = instances[0].pty.writes.length;
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);
  assert.equal(res.run.snapshot().steps[0].status, 'done');
  assert.equal(res.run.snapshot().steps[1].status, 'running', '上一步完成后自动进入下一步');
  assert.ok(instances[0].pty.writes.length > beforeDone, '下一步提示词应已写入');
  runner.stopAll();
});

test('startAll 未知 workflow / 会话不存在返回 not-found', async () => {
  const { session, runner } = await makeAllRunner();
  assert.equal(runner.startAll({ workflowId: 'ghost', sessionId: session.id }).code, 'not-found');
  assert.equal(runner.startAll({ workflowId: 'all', sessionId: 'ghost' }).code, 'not-found');
  runner.stopAll();
});

test('startAll 遇 advance=manual 步在该步后 paused，advance 续跑到 done', async () => {
  const W = [{ id: 'm', label: 'M', stages: [
    { id: 'x', label: 'X', group: '', advance: 'manual', prompts: ['p-x'] },
    { id: 'y', label: 'Y', group: '', prompts: ['p-y'] },
  ] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({});
  const runner = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => W, doneMarker: (token) => `DONE>${token}` });
  const res = runner.startAll({ workflowId: 'm', sessionId: session.id });
  const { runId } = res.run;
  assert.equal(res.run.snapshot().steps[0].status, 'running');
  assert.ok(!instances[0].pty.writes[0].includes('DONE>'), '交互步不应附加完成标记要求');
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);
  assert.equal(res.run.snapshot().status, 'running');
  assert.equal(res.run.snapshot().steps[0].status, 'running');
  assert.equal(res.run.snapshot().steps[1].status, 'waiting');
  res.run.advance();
  assert.equal(res.run.snapshot().steps[0].status, 'done');
  assert.equal(res.run.snapshot().steps[1].status, 'running');
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:1`);
  assert.equal(res.run.snapshot().status, 'done');
  runner.stopAll();
});

test('用户 advance 当前 running 的 manual 步：一次到位开始下一步并写提示词', async () => {
  const W = [{ id: 'mm', label: 'MM', stages: [
    { id: 'a', label: 'A', group: '', prompts: ['p-a'] },
    { id: 'm', label: 'M', group: '', advance: 'manual', prompts: ['p-m'] },
    { id: 'c', label: 'C', group: '', prompts: ['p-c'] },
  ] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({});
  const runner = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => W, doneMarker: (token) => `DONE>${token}` });
  const res = runner.startAll({ workflowId: 'mm', sessionId: session.id });
  const { runId } = res.run;
  // 第 0 步完成 → 第 1 步（manual）running
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);
  assert.equal(res.run.snapshot().steps[1].status, 'running');
  const writesBefore = instances[0].pty.writes.length;
  // 用户主动推进当前 manual 步：应打勾并立即开始第 2 步、写其提示词（不进入 paused）
  res.run.advance();
  const snap = res.run.snapshot();
  assert.equal(snap.steps[1].status, 'done');
  assert.equal(snap.steps[2].status, 'running');
  assert.equal(snap.status, 'running');
  assert.equal(instances[0].pty.writes.length, writesBefore + 1);
  assert.ok(instances[0].pty.writes[writesBefore].startsWith('p-c'));
  runner.stopAll();
});

test('onStatus 返回退订函数', async () => {
  const { runner } = await makeAllRunner();
  const off = runner.onStatus(() => {});
  assert.equal(typeof off, 'function');
  off();
});

const AGENT_WFS = [{
  id: 'agentwf', label: 'AGENTWF', stages: [
    { id: 's', label: 'S', group: '', prompts: ['p-a'] },
  ],
}];

async function makeAgentRunner(opts = {}) {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'AG', kind: 'agent', agentId: 'opencode', agentCmd: 'opencode' });
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => AGENT_WFS,
    doneMarker: (token) => `DONE>${token}`,
    agentReadyCheckMs: 10,
    agentReadySettleMs: 15,
    agentReadyIdleMs: 0,
    ...opts,
  });
  return { sm, instances, session, runner };
}

test('新建 Agent 启动慢：首个提示词等输入框出现后再写入', async () => {
  const { session, runner, instances } = await makeAgentRunner();
  const res = runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  assert.equal(res.ok, true);
  assert.equal(instances[0].pty.writes.length, 0, 'Agent 未就绪前不应写入提示词');
  instances[0].pty.__emitData('booting...\n');
  assert.equal(instances[0].pty.writes.length, 0);
  assert.equal(res.run.snapshot().steps[0].status, 'waiting');
  instances[0].pty.__emitData('\x1b[2mAsk anything\x1b[0m\n');
  assert.equal(instances[0].pty.writes.length, 0, '就绪后需静置等待再写入');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(instances[0].pty.writes.length, 1);
  assert.ok(instances[0].pty.writes[0].includes('p-a'));
  assert.equal(res.run.snapshot().steps[0].status, 'running');
  runner.stopAll();
});

test('Agent 已就绪（缓冲含输入框标记）时首个提示词立即写入', async () => {
  const { session, runner, instances } = await makeAgentRunner();
  session.ring.push('ctrl+p commands  tab agents  Ask anything');
  runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  assert.equal(instances[0].pty.writes.length, 1);
  assert.ok(instances[0].pty.writes[0].includes('p-a'));
  runner.stopAll();
});

test('等待 Agent 就绪超时后兜底写入首个提示词', async () => {
  const { session, runner, instances } = await makeAgentRunner({ agentReadyTimeoutMs: 20 });
  runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  assert.equal(instances[0].pty.writes.length, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(instances[0].pty.writes.length, 1);
  assert.ok(instances[0].pty.writes[0].includes('p-a'));
  runner.stopAll();
});

test('等待过程中长时间无输出（idle 超时）直接写入首个提示词（非 opencode 系）', async () => {
  const { session, runner, instances } = await makeAgentRunner({ agentReadyIdleMs: 30, agentReadyTimeoutMs: 5000 });
  session.agentId = 'claudecode';
  session.agentCmd = 'claudecode';
  runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  assert.equal(instances[0].pty.writes.length, 0);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(instances[0].pty.writes.length, 1);
  assert.ok(instances[0].pty.writes[0].includes('p-a'));
  runner.stopAll();
});

test('opencode 系 TUI 初始化长时间无输出时不按 idle 超时提前写入', async () => {
  const { session, runner, instances } = await makeAgentRunner({ agentReadyIdleMs: 30, agentReadyTimeoutMs: 5000, agentReadyCheckMs: 10 });
  session.agentId = 'nga';
  session.agentCmd = 'nga';
  runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  instances[0].pty.__emitData('\x1b[>0q\x1b]1337;Capabilities\x1b\\');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(instances[0].pty.writes.length, 0, '未出现输入框标记前不应写入');
  instances[0].pty.__emitData('\x1b[2mAsk anything\x1b[0m');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(instances[0].pty.writes.length, 1);
  runner.stopAll();
});

test('等待 Agent 就绪期间 abort 不再写入提示词', async () => {
  const { session, runner, instances } = await makeAgentRunner({ agentReadyTimeoutMs: 1000 });
  const res = runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  res.run.abort();
  instances[0].pty.__emitData('Ask anything');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instances[0].pty.writes.length, 0);
  runner.stopAll();
});

test('nga（opencode 系）启动输出不被误判就绪：等到输入框标记出现后才写入提示词', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'AG', kind: 'agent', agentId: 'nga', agentCmd: 'nga' });
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => AGENT_WFS,
    doneMarker: (token) => `DONE>${token}`,
    agentReadyQuietMs: 20,
    agentReadyCheckMs: 10,
    agentReadySettleMs: 15,
    agentReadyIdleMs: 0,
    agentReadyTimeoutMs: 5000,
  });
  const res = runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  instances[0].pty.__emitData('Windows PowerShell\r\nPS D:\\proj> nga\r\n');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(instances[0].pty.writes.length, 0, '仅 shell 回显不应判定 TUI 已就绪');
  assert.equal(res.run.snapshot().steps[0].status, 'waiting');
  instances[0].pty.__emitData('\x1b[2mAsk anything\x1b[0m\n');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(instances[0].pty.writes.length, 1);
  assert.ok(instances[0].pty.writes[0].includes('p-a'));
  runner.stopAll();
});

test('非 opencode Agent 首次输出后静默即视为就绪（quiet 判定）', async () => {
  const { session, runner, instances } = await makeAgentRunner({ agentReadyQuietMs: 20, agentReadyTimeoutMs: 1000 });
  session.agentId = 'claudecode';
  session.agentCmd = 'claudecode';
  runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  instances[0].pty.__emitData('Claude Code ready\n');
  assert.equal(instances[0].pty.writes.length, 0);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(instances[0].pty.writes.length, 1);
  runner.stopAll();
});

test('Agent 提示词写入后未确认：按周期重发，输出出现提示词痕迹后确认并停止重发', async () => {
  const { session, runner, instances } = await makeAgentRunner({ deliverCheckMs: 30, deliverMaxRetries: 2, enterDelayMs: 1000 });
  session.ring.push('Ask anything');
  const res = runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  const pty = instances[0].pty;
  const sendsOfPrompt = () => pty.writes.filter((w) => w.includes('p-a')).length;
  assert.equal(sendsOfPrompt(), 1);
  assert.equal(res.run.snapshot().steps[0].deliveryStatus, 'sent');
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(sendsOfPrompt() >= 2, '未确认时应定时重发提示词');
  pty.__emitData('\x1b[2mPasted text #1 +3 lines\x1b[0m');
  assert.equal(res.run.snapshot().steps[0].deliveryStatus, 'confirmed');
  const after = sendsOfPrompt();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sendsOfPrompt(), after, '确认后不再重发');
  runner.stopAll();
});

test('Agent 提示词未确认时默认持续每 5 秒重发，不因前几次失败终止；换行折叠的回显也能确认', async () => {
  const { session, runner, instances } = await makeAgentRunner({ deliverCheckMs: 15, enterDelayMs: 1000, agentReadySettleMs: 15 });
  session.ring.push('Ask anything');
  const res = runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  const runId = res.run.runId;
  const pty = instances[0].pty;
  const sendsOfPrompt = () => pty.writes.filter((w) => w.includes('p-a')).length;
  assert.ok(pty.writes.find((w) => w.includes('p-a')).includes(`[DF_PROMPT:${runId}:0]`), 'Agent 提示词应带投递标记');
  assert.ok(!pty.writes.find((w) => w.includes('p-a')).includes('<!--'), '投递标记不能含 !（opencode TUI 会触发 Shell 模式）');
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(sendsOfPrompt() >= 3, '未确认时应持续重发，不受旧的两三次上限限制');
  assert.equal(res.run.snapshot().status, 'running');
  // 模拟 TUI 把投递标记换行折叠后回显
  pty.__emitData(`\x1b[2mDF_PROMPT:${runId.slice(0, 8)}\n  ${runId.slice(8)}:0\x1b[0m`);
  assert.equal(res.run.snapshot().steps[0].deliveryStatus, 'confirmed');
  const after = sendsOfPrompt();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(sendsOfPrompt(), after, '确认后不再重发');
  runner.stopAll();
});

test('Agent 提示词多次重发仍未确认：标记本步失败并给出错误', async () => {
  const { session, runner, instances } = await makeAgentRunner({ deliverCheckMs: 20, deliverMaxRetries: 1, enterDelayMs: 1000 });
  session.ring.push('Ask anything');
  const res = runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  await new Promise((r) => setTimeout(r, 100));
  const snap = res.run.snapshot();
  assert.equal(snap.status, 'failed');
  assert.equal(snap.steps[0].status, 'error');
  assert.equal(snap.errorMessage, 'prompt not delivered');
  assert.ok(instances[0].pty.writes.filter((w) => w.includes('p-a')).length >= 2, '应至少重发过一次');
  runner.stopAll();
});

const AGENT_MULTI_WFS = [{
  id: 'agentmulti', label: 'AGENTMULTI', stages: [
    { id: 's1', label: 'S1', group: '', prompts: ['p-one'] },
    { id: 's2', label: 'S2', group: '', prompts: ['p-two'] },
  ],
}];

test('Agent 上一步完成后等 TUI 空闲再写下一步（就绪提示 + 静置）', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'AG', kind: 'agent', agentId: 'nga', agentCmd: 'nga' });
  session.ring.push('Ask anything');
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => AGENT_MULTI_WFS,
    doneMarker: (token) => `DONE>${token}`,
    agentReadySettleMs: 10,
    stepReadySettleMs: 25,
    stepReadyQuietMs: 200,
    stepReadyMaxMs: 500,
  });
  const res = runner.startAll({ workflowId: 'agentmulti', sessionId: session.id });
  const pty = instances[0].pty;
  assert.ok(pty.writes.some((w) => w.includes('p-one')));
  const writesBefore = pty.writes.length;
  pty.__emitData(`DF_DONE:${res.run.runId}:0`);
  // 标记一命中不能立刻写下一步：此时 TUI 仍在收尾
  assert.equal(pty.writes.length, writesBefore);
  assert.equal(res.run.snapshot().steps[1].status, 'waiting');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pty.writes.length, writesBefore, '等就绪提示/静默前不写下一步');
  // 局部重绘的页脚只回传 "ctrl+p comman" + 光标前进 + "s"
  pty.__emitData('\x1b[38;2;238;238;238mctrl+p \x1b[38;2;128;128;128mcomman\x1b[1Cs\x1b[35;6H');
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(pty.writes.some((w) => w.includes('p-two')), '就绪并静置后写入下一步提示词');
  runner.stopAll();
});

test('Agent 上一步完成后无就绪提示时按静默兜底进入下一步', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'AG', kind: 'agent', agentId: 'claudecode', agentCmd: 'claudecode' });
  session.ring.push('Ask anything');
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => AGENT_MULTI_WFS,
    doneMarker: (token) => `DONE>${token}`,
    agentReadySettleMs: 10,
    stepReadySettleMs: 10,
    stepReadyQuietMs: 40,
    stepReadyMaxMs: 300,
  });
  const res = runner.startAll({ workflowId: 'agentmulti', sessionId: session.id });
  const pty = instances[0].pty;
  pty.__emitData(`DF_DONE:${res.run.runId}:0`);
  assert.ok(!pty.writes.some((w) => w.includes('p-two')));
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(pty.writes.some((w) => w.includes('p-two')), '静默兜底后进入下一步');
  runner.stopAll();
});

test('Agent 上一步完成后等待就绪期间 abort 不再写下一步', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'AG', kind: 'agent', agentId: 'nga', agentCmd: 'nga' });
  session.ring.push('Ask anything');
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => AGENT_MULTI_WFS,
    doneMarker: (token) => `DONE>${token}`,
    agentReadySettleMs: 10,
    stepReadySettleMs: 20,
    stepReadyQuietMs: 200,
    stepReadyMaxMs: 500,
  });
  const res = runner.startAll({ workflowId: 'agentmulti', sessionId: session.id });
  const pty = instances[0].pty;
  pty.__emitData(`DF_DONE:${res.run.runId}:0`);
  res.run.abort();
  pty.__emitData('ctrl+p commands');
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(!pty.writes.some((w) => w.includes('p-two')), 'abort 后等待被取消，不写下一步');
});

test('Agent 会话写提示词分两次发送：正文与回车分离', async () => {
  const { session, runner, instances } = await makeAgentRunner({ enterDelayMs: 10 });
  session.ring.push('Ask anything');
  runner.startAll({ workflowId: 'agentwf', sessionId: session.id });
  const pty = instances[0].pty;
  assert.ok(!pty.writes[0].endsWith('\r'), '正文不应与回车同一次写入');
  assert.ok(pty.writes[0].includes('p-a'));
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(pty.writes.some((w) => w === '\r'), '应单独补发回车');
  runner.stopAll();
});

test('resumeAll 跳过已完成步骤，从第一个未完成步骤继续', async () => {
  const { session, runner, instances } = await makeAllRunner();
  const res = runner.resumeAll({
    workflowId: 'all', sessionId: session.id,
    doneIds: ['s1#0'], startIndex: 1,
  });
  assert.equal(res.ok, true);
  const snap = res.run.snapshot();
  assert.equal(snap.status, 'running');
  assert.equal(snap.currentIndex, 1);
  assert.deepEqual(snap.steps.map((s) => s.status), ['done', 'running', 'waiting']);
  assert.ok(instances[0].pty.writes.length === 1);
  assert.ok(instances[0].pty.writes[0].includes('p-2'), '只发送未完成步骤的提示词');
  assert.ok(!instances[0].pty.writes[0].includes('p-1'));
  runner.stopAll();
});

test('resumeAll 支持步骤子集（分组续跑）并忽略已完成定位下一个', async () => {
  const { session, runner, instances } = await makeGroupRunner();
  const res = runner.resumeAll({
    workflowId: 'gw', sessionId: session.id,
    stepIds: ['a#0', 'a#1', 'b#0'],
    doneIds: ['a#0'], startIndex: 1,
  });
  assert.equal(res.ok, true);
  const snap = res.run.snapshot();
  assert.deepEqual(snap.steps.map((s) => s.id), ['a#0', 'a#1', 'b#0']);
  assert.equal(snap.currentIndex, 1);
  assert.deepEqual(snap.steps.map((s) => s.status), ['done', 'running', 'waiting']);
  assert.ok(instances[0].pty.writes[0].includes('p-a1'));
  runner.stopAll();
});

test('resumeAll 全部步骤已完成时直接返回 done 不写入', async () => {
  const { session, runner, instances } = await makeAllRunner();
  const res = runner.resumeAll({ workflowId: 'all', sessionId: session.id, doneIds: ['s1#0', 's2#0', 's2#1'] });
  assert.equal(res.ok, true);
  assert.equal(res.done, true);
  assert.equal(instances[0].pty.writes.length, 0);
});

test('resumeAll 会话已有活动运行时返回 busy', async () => {
  const { session, runner } = await makeAllRunner();
  runner.startAll({ workflowId: 'all', sessionId: session.id });
  const res = runner.resumeAll({ workflowId: 'all', sessionId: session.id, doneIds: [] });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'busy');
  runner.stopAll();
});

test('resumeAll 续跑的首个未完成步骤仍前置工作流目录提示', async () => {
  const W = [{ id: 'rd', label: 'RD', dir: '/wf/100_rd', stages: [
    { id: 'a', label: 'A', group: '', prompts: ['p0'] },
    { id: 'b', label: 'B', group: '', prompts: ['p1'] },
  ] }];
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'RD' });
  const runner = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => W, doneMarker: (t) => `DONE>${t}` });
  const res = runner.resumeAll({ workflowId: 'rd', sessionId: session.id, doneIds: ['a#0'], startIndex: 1 });
  assert.equal(res.ok, true);
  const hint = workflowDirHint('/wf/100_rd', session.cwd);
  assert.ok(instances[0].pty.writes[0].startsWith(hint));
  assert.ok(instances[0].pty.writes[0].includes('p1'));
  runner.stopAll();
});
