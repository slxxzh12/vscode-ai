import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { buildSpawnSpec, createRunner, resolveCwd } from '../scheduler/runner.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sched-run-')); }

function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4321;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => child.emit('close', null);
  return child;
}

test('resolveCwd 优先级：task.cwd > 项目根 > fallback', () => {
  assert.equal(resolveCwd({ cwd: 'C:/a' }, 'C:/proj', 'C:/fb'), 'C:/a');
  assert.equal(resolveCwd({ cwd: null }, 'C:/proj', 'C:/fb'), 'C:/proj');
  assert.equal(resolveCwd({ cwd: null }, null, 'C:/fb'), 'C:/fb');
});

test('buildSpawnSpec：shell / ai', () => {
  const shell = buildSpawnSpec({ type: 'shell', command: 'echo hi' }, { cwd: 'C:/p' });
  if (process.platform === 'win32') {
    assert.equal(shell.bin, 'powershell.exe');
    assert.deepEqual(shell.args, ['-NoProfile', '-NonInteractive', '-Command', 'echo hi']);
  } else {
    assert.deepEqual(shell.args, ['-c', 'echo hi']);
  }
  assert.equal(shell.cwd, 'C:/p');

  const ai = buildSpawnSpec({ type: 'ai' }, { cwd: 'C:/p', aiBin: 'myopencode', aiPrompt: 'do it' });
  assert.equal(ai.bin, 'myopencode');
  assert.deepEqual(ai.args, ['run', '--auto', 'do it']);

  const aiFm = buildSpawnSpec({ type: 'ai' }, { cwd: 'C:/p', aiBin: 'myopencode', aiPrompt: '---\ndescription: x\n---\nHello' });
  assert.deepEqual(aiFm.args, ['run', '--auto', 'Hello']);

  const aiCmd = buildSpawnSpec({ type: 'ai', ai: { source: 'command', commandName: 'review.md' } }, { cwd: 'C:/p', aiBin: 'myopencode' });
  assert.deepEqual(aiCmd.args, ['run', '--auto', '--command', 'review']);

  const aiFile = buildSpawnSpec({ type: 'ai', filePath: 'C:/x/run.md', ai: { source: 'file', prompt: 'go' } }, { cwd: 'C:/p', aiBin: 'myopencode' });
  assert.deepEqual(aiFile.args, ['run', '--auto', 'go', '--file', 'C:/x/run.md']);
  const aiFileNoMsg = buildSpawnSpec({ type: 'ai', filePath: 'C:/x/run.md', ai: { source: 'file' } }, { cwd: 'C:/p', aiBin: 'myopencode' });
  assert.deepEqual(aiFileNoMsg.args, ['run', '--auto', '--file', 'C:/x/run.md']);

  const aiEnv = buildSpawnSpec({ type: 'ai', ai: { source: 'prompt', prompt: 'x' } }, { cwd: 'C:/p', opencodeDataDir: 'C:/oc-data' });
  assert.deepEqual(aiEnv.env, { OPENCODE_SKIP_SAFE_CHECK: '1', XDG_DATA_HOME: 'C:/oc-data' });
  const aiNoData = buildSpawnSpec({ type: 'ai', ai: { source: 'prompt', prompt: 'x' } }, { cwd: 'C:/p' });
  assert.deepEqual(aiNoData.env, { OPENCODE_SKIP_SAFE_CHECK: '1' });

  assert.throws(() => buildSpawnSpec({ type: 'script' }, { cwd: '.' }), /unknown task type/);
});

test('run 把 stdout/stderr 写入日志并返回退出码', async () => {
  const dir = tmpDir();
  const child = fakeChild();
  let captured = null;
  const runner = createRunner({ spawnFn: (bin, args, opts) => { captured = { bin, args, opts }; return child; }, killChild: () => {} });
  const logPath = path.join(dir, 'r1.log');
  const p = runner.run({ runId: 'r1', spec: { bin: 'echo', args: ['hi'], cwd: dir }, logPath, timeoutMs: 0 });
  child.stdout.emit('data', 'out-');
  child.stderr.emit('data', 'err');
  child.emit('close', 0);
  const res = await p;
  assert.equal(res.exitCode, 0);
  assert.equal(res.timedOut, false);
  assert.equal(res.stdout, 'out-');
  assert.equal(fs.readFileSync(logPath, 'utf8'), 'out-err');
  assert.equal(captured.bin, 'echo');
});

test('run：Windows 上 .cmd 走 cmd.exe /d /s /c 包装（CVE-2024-27980）', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmpDir();
  const child = fakeChild();
  let captured = null;
  const runner = createRunner({ spawnFn: (bin, args) => { captured = { bin, args }; return child; }, killChild: () => {} });
  const p = runner.run({ runId: 'r4', spec: { bin: 'C:/tools/nga.cmd', args: ['run', 'x'], cwd: dir }, logPath: path.join(dir, 'r4.log'), timeoutMs: 0 });
  child.emit('close', 0);
  await p;
  assert.equal(captured.bin, process.env.ComSpec || 'cmd.exe');
  assert.deepEqual(captured.args, ['/d', '/s', '/c', 'C:/tools/nga.cmd', 'run', 'x']);
});

test('run 超时 kill 子进程并标记 timedOut', async () => {
  const dir = tmpDir();
  const child = fakeChild();
  let killed = false;
  const runner = createRunner({ spawnFn: () => child, killChild: () => { killed = true; } });
  const p = runner.run({ runId: 'r2', spec: { bin: 'sleep', args: [], cwd: dir }, logPath: path.join(dir, 'r2.log'), timeoutMs: 20 });
  const res = await p;
  assert.equal(res.timedOut, true);
  assert.equal(killed, true);
});

test('stop 终止运行中的子进程', () => {
  const dir = tmpDir();
  const child = fakeChild();
  let killed = 0;
  const runner = createRunner({ spawnFn: () => child, killChild: () => { killed++; child.emit('close', null); } });
  runner.run({ runId: 'r3', spec: { bin: 'x', args: [], cwd: dir }, logPath: path.join(dir, 'r3.log'), timeoutMs: 0 });
  assert.equal(runner.isRunning('r3'), true);
  assert.equal(runner.stop('r3'), true);
  assert.equal(killed, 1);
});

test('buildSpawnSpec：传入 runContextPath 时注入 DEVFLOW_RUN_CONTEXT', () => {
  const ctx = 'C:/data/scheduler/tasks/t/r/run.json';
  const shell = buildSpawnSpec({ type: 'shell', command: 'echo' }, { cwd: 'C:/p', runContextPath: ctx });
  assert.equal(shell.env.DEVFLOW_RUN_CONTEXT, ctx);

  const ai = buildSpawnSpec({ type: 'ai', ai: { source: 'prompt', prompt: 'x' } }, { cwd: 'C:/p', runContextPath: ctx });
  assert.equal(ai.env.DEVFLOW_RUN_CONTEXT, ctx);
  assert.equal(ai.env.OPENCODE_SKIP_SAFE_CHECK, '1');
});

test('buildSpawnSpec：AI 命令注入作业回调环境变量', () => {
  const cb = { jobId: 'j1', token: 'tk', url: 'http://127.0.0.1:22222/api/scheduler/jobs/j1/callback' };
  const ai = buildSpawnSpec({ type: 'ai', ai: { source: 'prompt', prompt: 'x' } }, { cwd: 'C:/p', jobCallback: cb });
  assert.equal(ai.env.DEVFLOW_JOB_ID, 'j1');
  assert.equal(ai.env.DEVFLOW_JOB_TOKEN, 'tk');
  assert.equal(ai.env.DEVFLOW_JOB_CALLBACK, cb.url);
});

test('buildSpawnSpec：AI prompt 任务使用临时 prompt.md 启动', () => {
  const spec = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt' } },
    { cwd: 'C:/p', aiBin: 'nga.exe', aiPrompt: 'hello', promptFilePath: 'C:/data/tasks/t/r/prompt.md' },
  );
  assert.equal(spec.bin, 'nga.exe');
  assert.equal(spec.args[0], 'run');
  assert.equal(spec.args[1], '--auto');
  assert.ok(spec.args[2]);
  assert.deepEqual(spec.args.slice(3), ['--file', 'C:/data/tasks/t/r/prompt.md']);
});

test('buildSpawnSpec：Claude 系（claudecode/codeagentcli）用 -p {prompt}，续会话用 --resume，不用 opencode 的 run/--format', () => {
  const claude = { id: 'claudecode', cmd: 'claudecode', resume: 'claude', runArgs: '' };
  const spec = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt' } },
    { cwd: 'C:/p', aiBin: 'claudecode', agent: claude, aiPrompt: 'hello', jsonFormat: true },
  );
  assert.equal(spec.bin, 'claudecode');
  assert.deepEqual(spec.args, ['--permission-mode', 'bypassPermissions', '-p', 'hello']);

  const resumed = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt', sessionId: '11111111-1111-4111-8111-111111111111' } },
    { cwd: 'C:/p', aiBin: 'codeagentcli', agent: { id: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' }, aiPrompt: 'hi' },
  );
  assert.deepEqual(resumed.args, ['--resume', '11111111-1111-4111-8111-111111111111', '--permission-mode', 'bypassPermissions', '-p', 'hi']);

  const fromFile = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt' } },
    { cwd: 'C:/p', aiBin: 'claudecode', agent: claude, aiPrompt: 'raw', promptFilePath: 'C:/tmp/p.md' },
  );
  assert.deepEqual(fromFile.args, ['--permission-mode', 'bypassPermissions', '--add-dir', 'C:/tmp', '-p', 'raw']);

  const custom = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt' } },
    { cwd: 'C:/p', aiBin: 'codeagentcli', agent: { id: 'codeagentcli', cmd: 'codeagentcli', runArgs: '--print {prompt} --yes' }, aiPrompt: 'hi' },
  );
  assert.deepEqual(custom.args, ['--permission-mode', 'bypassPermissions', '--print', 'hi', '--yes']);

  const foreignSid = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt', sessionId: 'ses_old_opencode' } },
    { cwd: 'C:/p', aiBin: 'claudecode', agent: claude, aiPrompt: 'hi' },
  );
  assert.deepEqual(foreignSid.args, ['--permission-mode', 'bypassPermissions', '-p', 'hi'], '跨家族 sessionId 不传给 Claude，避免启动即失败');
});

test('buildSpawnSpec：AI 任务带 sessionId 时追加 --session 续接会话', () => {
  const spec = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt', sessionId: 'ses_x' } },
    { cwd: 'C:/p', aiBin: 'opencode', aiPrompt: 'hi', promptFilePath: 'C:/d/p.md' },
  );
  assert.equal(spec.args[0], 'run');
  assert.deepEqual(spec.args.slice(1, 4), ['--auto', '--session', 'ses_x']);
});

test('buildSpawnSpec：AI 任务带 agent 时追加 --agent（代码生成用 developer）', () => {
  const spec = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt', agent: 'developer', sessionId: 'ses_x' } },
    { cwd: 'C:/p', aiBin: 'opencode', aiPrompt: 'hi', promptFilePath: 'C:/d/p.md' },
  );
  assert.equal(spec.args[0], 'run');
  assert.deepEqual(spec.args.slice(1, 6), ['--auto', '--agent', 'developer', '--session', 'ses_x']);
  const cmd = buildSpawnSpec(
    { type: 'ai', ai: { source: 'command', commandName: 'c.md', agent: 'developer' } },
    { cwd: 'C:/p', aiBin: 'opencode' },
  );
  assert.ok(cmd.args.includes('--agent') && cmd.args.includes('developer'));
});

test('buildSpawnSpec：opencode/nga 非交互 run 默认带 --auto 放行权限', () => {
  const spec = buildSpawnSpec(
    { type: 'ai', ai: { source: 'prompt' } },
    { cwd: 'C:/p', aiBin: 'nga.exe', aiPrompt: 'hi' },
  );
  assert.equal(spec.args[0], 'run');
  assert.ok(spec.args.includes('--auto'));
});
