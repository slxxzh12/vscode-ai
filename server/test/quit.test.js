import test from 'node:test';
import assert from 'node:assert/strict';
import { killTree, killAllOpencodeProcesses, killAllAgents, quitAfterKill } from '../quit.js';

function recorder() {
  const calls = [];
  return { calls, fn: (cmd, args) => { calls.push({ cmd, args }); return { unref() {} }; } };
}

test('killTree：Windows 用 taskkill /F /T /PID 杀整棵树', () => {
  const r = recorder();
  killTree(4321, { platform: 'win32', spawnFn: r.fn });
  assert.deepEqual(r.calls[0], { cmd: 'taskkill', args: ['/F', '/T', '/PID', '4321'] });
});

test('killTree：非法 pid 不调用 spawn', () => {
  const r = recorder();
  killTree(0, { platform: 'win32', spawnFn: r.fn });
  killTree('abc', { platform: 'win32', spawnFn: r.fn });
  assert.equal(r.calls.length, 0);
});

test('killAllOpencodeProcesses：Windows 按映像名结束 opencode.exe', () => {
  const r = recorder();
  killAllOpencodeProcesses({ platform: 'win32', spawnFn: r.fn });
  assert.deepEqual(r.calls[0], { cmd: 'taskkill', args: ['/F', '/T', '/IM', 'opencode.exe'] });
});

test('killAllAgents：结束 agent 会话（及其 PTY 进程树）后全局结束 opencode', () => {
  const r = recorder();
  const killed = [];
  const sessionManager = {
    live: () => [
      { id: 's1', kind: 'agent', pty: { pid: 111 } },
      { id: 's2', kind: 'shell', pty: { pid: 222 } },
      { id: 's3', kind: 'agent', pty: null },
    ],
    kill: (id) => { killed.push(id); return true; },
  };
  const count = killAllAgents({ sessionManager, platform: 'win32', spawnFn: r.fn, logger: { info() {} } });
  assert.equal(count, 2, '只把 agent 会话计入');
  assert.deepEqual(killed, ['s1', 's3']);
  assert.ok(r.calls.some((c) => c.cmd === 'taskkill' && c.args.join(' ') === '/F /T /PID 111'), '杀掉 agent 的 pty 进程树');
  assert.ok(r.calls.some((c) => c.args.includes('/IM')), '兜底全局结束 opencode');
});

test('quitAfterKill：先杀 agent 再异步退出', async () => {
  const r = recorder();
  const killed = [];
  let exited = null;
  const sessionManager = { live: () => [{ id: 'a', kind: 'agent', pty: { pid: 9 } }], kill: (id) => killed.push(id) };
  const ret = quitAfterKill({
    sessionManager, platform: 'win32', spawnFn: r.fn, delayMs: 0,
    exit: (code) => { exited = code; }, logger: { info() {} },
  });
  assert.equal(ret.agents, 1);
  assert.deepEqual(killed, ['a']);
  assert.equal(exited, null, '退出是异步的');
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(exited, 0);
});
