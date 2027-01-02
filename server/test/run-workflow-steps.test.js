import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSteps, runAgentStep, extractSessionId, withSession } from '../run-workflow-steps.mjs';

test('buildSteps：按 until 截止并注入 context', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rws-')), '100_wf');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(dir, '200_提交代码.md'), 'COMMIT');
  fs.writeFileSync(path.join(dir, '300_Z.md'), 'ZZZ');
  const steps = buildSteps(path.dirname(dir), '100_wf', { until: '提交代码', context: 'CTX-US' });
  assert.equal(steps.length, 1);
  assert.match(steps[0].prompt, /CTX-US/);
  assert.match(steps[0].prompt, /AAA/);
  assert.equal(steps[0].stage, 'A');
});

test('buildSteps：until=提交代码 也截止在 Push代码到分支 步骤之前', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rws-push-')), '100_wf');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_实现.md'), 'IMPL');
  fs.writeFileSync(path.join(dir, '400_Push代码到分支.md'), 'PUSH');
  fs.writeFileSync(path.join(dir, '600_打开合并请求.md'), 'MR');
  const steps = buildSteps(path.dirname(dir), '100_wf', { until: '提交代码' });
  assert.equal(steps.length, 1);
  assert.equal(steps[0].stage, '实现');
  assert.equal(steps[0].prompt, 'IMPL');
});

test('buildSteps：工作流内文件夹的 SKILL.md 也按顺序纳入执行', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-skillfolder-'));
  const wfDir = path.join(root, '000_常用工作流');
  const skillDir = path.join(wfDir, 'void_verify_client');
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_准备.md'), 'PREP');
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), 'SKILL_BODY');
  fs.writeFileSync(path.join(skillDir, 'scripts', 'run.mjs'), 'console.log(1)');
  try {
    const steps = buildSteps(root, '000_常用工作流');
    assert.equal(steps.length, 2);
    assert.equal(steps[0].stage, '准备');
    assert.equal(steps[0].prompt, 'PREP');
    assert.equal(steps[1].stage, 'SKILL');
    assert.equal(steps[1].prompt, 'SKILL_BODY');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildSteps：000_系统提示词 合并进首个真实步骤，不单独成步', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-hint-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '000_系统提示词.md'), 'HINT_ONLY');
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'REAL_TASK');
  try {
    const steps = buildSteps(root, '100_demo');
    assert.equal(steps.length, 1);
    assert.match(steps[0].prompt, /HINT_ONLY/);
    assert.match(steps[0].prompt, /REAL_TASK/);
    assert.equal(steps[0].hinted, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('extractSessionId：只认 JSON 事件行，忽略正文/测试源码片段', () => {
  assert.equal(extractSessionId('{"type":"text","sessionID":"ses_a"}\n'), 'ses_a');
  assert.equal(extractSessionId('{"sessionId":"ses_b"}'), 'ses_b');
  assert.equal(extractSessionId('plain text'), '');
  assert.equal(extractSessionId(`  assert.equal(extractSessionId('{"type":"text","sessionID":"ses_a"}\\n'), 'ses_a');`), '');
  assert.equal(extractSessionId('log: {"sessionID":"ses_fake"} inline'), '');
});

test('withSession：codex 在 exec 后插入 resume <id>，已存在 resume 不重复', () => {
  assert.deepEqual(
    withSession(['exec', '--skip-git-repo-check', 'hi'], 'sid-1', 'codex'),
    ['exec', 'resume', 'sid-1', '--skip-git-repo-check', 'hi'],
  );
  assert.deepEqual(
    withSession(['exec', 'resume', 'sid-1', 'hi'], 'sid-2', 'codex'),
    ['exec', 'resume', 'sid-1', 'hi'],
  );
});

test('run-workflow-steps 多步骤复用同一 sessionId 并写状态文件', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-session-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'STEP_A');
  fs.writeFileSync(path.join(wfDir, '200_B.md'), 'STEP_B');
  const logFile = path.join(root, 'calls.jsonl');
  const stateFile = path.join(root, 'state.json');
  const agentScript = path.join(root, 'fake-agent.cjs');
  fs.writeFileSync(agentScript, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const si = args.indexOf('--session');
    const session = si >= 0 ? args[si + 1] : '';
    const prompt = args[args.length - 1];
    fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ session, prompt }) + '\\n');
    console.log(JSON.stringify({ type: 'text', sessionID: session || 'ses_first', text: prompt }));
  `);
  const script = new URL('../run-workflow-steps.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const childEnv = { ...process.env };
  delete childEnv.DEVFLOW_CODEGEN_SESSION_FILE;
  const r = spawnSync(process.execPath, [
    script, `--dir=${root}`, '--workflow=100_demo', `--cwd=${root}`, `--state=${stateFile}`,
  ], {
    encoding: 'utf8',
    env: {
      ...childEnv,
      DEVFLOW_CODEGEN_AGENT: process.execPath,
      DEVFLOW_CODEGEN_ARGS: `${agentScript} {prompt}`,
      DEVFLOW_CODEGEN_IDLE_MS: '60000',
    },
  });
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const calls = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].session, '');
    assert.match(calls[0].prompt, /STEP_A/);
    assert.match(calls[0].prompt, /Workflow directory|工作流目录/i);
    assert.ok(calls[0].prompt.includes(wfDir), '首步提示词应包含工作流目录');
    assert.ok(calls[0].prompt.includes(root), '首步提示词应包含工作目录');
    assert.equal(calls[1].session, 'ses_first');
    assert.match(calls[1].prompt, /STEP_B/);
    assert.ok(!/Workflow directory|工作流目录/i.test(calls[1].prompt), '工作流目录提示只在最前面注入一次');
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.total, 2);
    assert.equal(state.completedThrough, 1);
    assert.equal(state.sessionId, 'ses_first');
    assert.equal(state.status, 'done');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('run-workflow-steps：Claude family 首步用 --session-id，后续步骤用 --resume（不用 --session）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-claude-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'STEP_A');
  fs.writeFileSync(path.join(wfDir, '200_B.md'), 'STEP_B');
  const logFile = path.join(root, 'calls.jsonl');
  const stateFile = path.join(root, 'state.json');
  const agentScript = path.join(root, 'fake-agent.cjs');
  fs.writeFileSync(agentScript, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const flag = args.find((a) => a === '--session' || a === '--resume' || a === '--session-id') || '';
    const idx = flag ? args.indexOf(flag) : -1;
    const session = idx >= 0 ? args[idx + 1] : '';
    const prompt = args[args.length - 1];
    fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ flag, idx, session, prompt, args }) + '\\n');
  `);
  const script = new URL('../run-workflow-steps.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  // 用包装脚本当 Agent 可执行文件，模拟真实 CLI 把全局参数放在 runArgs 之前
  const isWin = process.platform === 'win32';
  const agentBin = path.join(root, isWin ? 'fake-agent.cmd' : 'fake-agent');
  if (isWin) fs.writeFileSync(agentBin, `@echo off\r\n"${process.execPath}" "${agentScript}" %*`, 'utf8');
  else {
    fs.writeFileSync(agentBin, `#!/bin/sh\nexec "${process.execPath}" "${agentScript}" "$@"\n`, 'utf8');
    fs.chmodSync(agentBin, 0o755);
  }
  const childEnv = { ...process.env };
  delete childEnv.DEVFLOW_CODEGEN_SESSION_FILE;
  delete childEnv.DEVFLOW_CODEGEN_AGENT_FAMILY;
  const r = spawnSync(process.execPath, [
    script, `--dir=${root}`, '--workflow=100_demo', `--cwd=${root}`, `--state=${stateFile}`,
  ], {
    encoding: 'utf8',
    env: {
      ...childEnv,
      DEVFLOW_CODEGEN_AGENT: agentBin,
      DEVFLOW_CODEGEN_ARGS: '-p {prompt}',
      DEVFLOW_CODEGEN_AGENT_FAMILY: 'claude',
      DEVFLOW_CODEGEN_IDLE_MS: '60000',
    },
  });
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const calls = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].flag, '--session-id');
    assert.ok(calls[0].idx >= 0 && calls[0].idx < calls[0].args.indexOf('-p'), '会话参数放在 -p 之前');
    assert.equal(calls[0].args.indexOf('-p'), calls[0].idx + 2, '-p 后紧跟提示词');
    assert.ok(calls[0].session);
    assert.ok(calls[0].args.includes('--permission-mode'));
    assert.ok(calls[0].args.includes('bypassPermissions'));
    assert.ok(calls[0].args.includes('--add-dir'));
    assert.equal(calls[1].flag, '--resume');
    assert.ok(calls[1].idx >= 0 && calls[1].idx < calls[1].args.indexOf('-p'), '会话参数放在 -p 之前');
    assert.equal(calls[1].args.indexOf('-p'), calls[1].idx + 2, '-p 后紧跟提示词');
    assert.equal(calls[1].session, calls[0].session);
    assert.ok(!calls.some((c) => c.flag === '--session'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('run-workflow-steps：opencode family 非交互 run 自动带 --auto 放行权限', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-opencode-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'STEP_A');
  const logFile = path.join(root, 'calls.jsonl');
  const stateFile = path.join(root, 'state.json');
  const agentScript = path.join(root, 'fake-agent.cjs');
  fs.writeFileSync(agentScript, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args }) + '\\n');
    console.log(JSON.stringify({ type: 'text', sessionID: 'ses_oc', text: 'ok' }));
  `);
  const script = new URL('../run-workflow-steps.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const isWin = process.platform === 'win32';
  const agentBin = path.join(root, isWin ? 'fake-agent.cmd' : 'fake-agent');
  if (isWin) fs.writeFileSync(agentBin, `@echo off\r\n"${process.execPath}" "${agentScript}" %*`, 'utf8');
  else {
    fs.writeFileSync(agentBin, `#!/bin/sh\nexec "${process.execPath}" "${agentScript}" "$@"\n`, 'utf8');
    fs.chmodSync(agentBin, 0o755);
  }
  const childEnv = { ...process.env };
  delete childEnv.DEVFLOW_CODEGEN_SESSION_FILE;
  delete childEnv.DEVFLOW_CODEGEN_AGENT_FAMILY;
  const r = spawnSync(process.execPath, [
    script, `--dir=${root}`, '--workflow=100_demo', `--cwd=${root}`, `--state=${stateFile}`,
  ], {
    encoding: 'utf8',
    env: {
      ...childEnv,
      DEVFLOW_CODEGEN_AGENT: agentBin,
      DEVFLOW_CODEGEN_ARGS: 'run {prompt}',
      DEVFLOW_CODEGEN_AGENT_FAMILY: 'opencode',
      DEVFLOW_CODEGEN_IDLE_MS: '60000',
    },
  });
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const calls = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes('--auto'), 'opencode run 应自动带 --auto');
    assert.equal(calls[0].args.filter((a) => a === '--auto').length, 1);
    assert.ok(!calls[0].args.includes('--permission-mode'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runAgentStep：从 sessionFile 读取已发现会话 ID 并注入 --session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-session-'));
  const script = path.join(dir, 'agent.js');
  const sessionFile = path.join(dir, 'session.txt');
  fs.writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2)));\n', 'utf8');
  fs.writeFileSync(sessionFile, 'ses_from_file\n', 'utf8');
  const chunks = [];
  const out = { write: (c) => { chunks.push(String(c)); return true; } };
  const err = { write: () => true };
  try {
    const r = await runAgentStep({
      agent: process.execPath, args: [script], cwd: dir, label: '第 1 步',
      idleMs: 0, maxRestarts: 0, out, err, sessionFile,
    });
    assert.equal(r.status, 0);
    const text = chunks.join('');
    assert.ok(text.includes('--session'));
    assert.ok(text.includes('ses_from_file'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runAgentStep：空闲超时后用 retryArgs 要求 Agent 继续执行', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-continue-'));
  const first = path.join(dir, 'first.js');
  const retry = path.join(dir, 'retry.js');
  fs.writeFileSync(first, 'console.log("first-run"); setTimeout(() => {}, 10000);\n', 'utf8');
  fs.writeFileSync(retry, 'console.log("continued"); process.exit(0);\n', 'utf8');
  const chunks = [];
  const out = { write: (c) => { chunks.push(String(c)); return true; } };
  const err = { write: () => true };
  try {
    const r = await runAgentStep({
      agent: process.execPath, args: [first], retryArgs: [retry], cwd: dir, label: '第 1 步',
      // 留足余量：整套测试并行运行时子进程启动可能超过 150ms，过小会误杀首轮/续跑进程导致偶发失败。
      idleMs: 800, maxRestarts: 2, out, err,
    });
    assert.equal(r.status, 0);
    assert.equal(r.restarts, 1);
    const text = chunks.join('');
    assert.ok(text.includes('要求 Agent 继续执行'));
    assert.ok(text.includes('continued'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runAgentStep：心跳定时检查输出，未检测到成功结果时要求 Agent 继续执行', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-heartbeat-'));
  const first = path.join(dir, 'first.js');
  const retry = path.join(dir, 'retry.js');
  const resultFile = path.join(dir, 'agent-result.json');
  fs.writeFileSync(first, 'setInterval(() => console.log("still-working"), 80);\n', 'utf8');
  fs.writeFileSync(retry, `const fs=require("node:fs"); fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ status: "success", summary: "ok" })); console.log("done-after-heartbeat"); process.exit(0);\n`, 'utf8');
  const chunks = [];
  const out = { write: (c) => { chunks.push(String(c)); return true; } };
  const err = { write: () => true };
  try {
    const r = await runAgentStep({
      agent: process.execPath, args: [first], retryArgs: [retry], cwd: dir, label: '第 1 步',
      idleMs: 0, heartbeatMs: 800, maxRestarts: 2, out, err, resultPath: resultFile,
    });
    assert.equal(r.status, 0);
    assert.equal(r.restarts, 1);
    const text = chunks.join('');
    assert.ok(text.includes('心跳检查'));
    assert.ok(text.includes('要求 Agent 继续执行'));
    assert.ok(text.includes('done-after-heartbeat'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('run-workflow-steps：结果失败时要求 Agent 继续执行直到成功', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-result-continue-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'STEP_A');
  const callsFile = path.join(root, 'calls.jsonl');
  const resultFile = path.join(root, 'agent-result.json');
  const agentScript = path.join(root, 'fake-agent.cjs');
  fs.writeFileSync(agentScript, `
    const fs = require('node:fs');
    const calls = ${JSON.stringify(callsFile)};
    const resultPath = process.env.DEVFLOW_AGENT_RESULT_PATH;
    const prompt = process.argv[process.argv.length - 1];
    let n = 0; try { n = fs.readFileSync(calls, 'utf8').trim().split(/\\r?\\n/).length; } catch {}
    fs.appendFileSync(calls, JSON.stringify({ prompt }) + '\\n');
    if (n === 0) fs.writeFileSync(resultPath, JSON.stringify({ status: 'failed', summary: 'bad', error: 'not yet' }));
    else fs.writeFileSync(resultPath, JSON.stringify({ status: 'success', summary: 'ok' }));
    console.log(JSON.stringify({ type: 'text', text: 'done' }));
  `);
  const script = new URL('../run-workflow-steps.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const childEnv = { ...process.env };
  delete childEnv.DEVFLOW_CODEGEN_SESSION_FILE;
  delete childEnv.DEVFLOW_CODEGEN_HEARTBEAT_MS;
  const r = spawnSync(process.execPath, [
    script, `--dir=${root}`, '--workflow=100_demo', `--cwd=${root}`,
  ], {
    encoding: 'utf8',
    env: {
      ...childEnv,
      DEVFLOW_CODEGEN_AGENT: process.execPath,
      DEVFLOW_CODEGEN_ARGS: `${agentScript} {prompt}`,
      DEVFLOW_AGENT_RESULT_PATH: resultFile,
      DEVFLOW_CODEGEN_IDLE_MS: '60000',
    },
  });
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.match(calls[0].prompt, /STEP_A/);
    assert.match(calls[1].prompt, /未成功|continue executing/i);
    assert.equal(JSON.parse(fs.readFileSync(resultFile, 'utf8')).status, 'success');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('run-workflow-steps：Agent 中途退出未写结果时不推进，定期重开同一 session 续跑直到全部 success', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-midway-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'STEP_A');
  fs.writeFileSync(path.join(wfDir, '200_B.md'), 'STEP_B');
  const callsFile = path.join(root, 'calls.jsonl');
  const resultFile = path.join(root, 'agent-result.json');
  const stateFile = path.join(root, 'state.json');
  const agentScript = path.join(root, 'fake-agent.cjs');
  fs.writeFileSync(agentScript, `
    const fs = require('node:fs');
    const calls = ${JSON.stringify(callsFile)};
    const resultPath = process.env.DEVFLOW_AGENT_RESULT_PATH;
    const args = process.argv.slice(2);
    const si = args.indexOf('--session');
    const session = si >= 0 ? args[si + 1] : '';
    const prompt = args[args.length - 1];
    let n = 0; try { n = fs.readFileSync(calls, 'utf8').trim().split(/\\r?\\n/).length; } catch {}
    fs.appendFileSync(calls, JSON.stringify({ n, session, prompt }) + '\\n');
    console.log(JSON.stringify({ type: 'text', sessionID: session || 'ses_mid', text: prompt }));
    if (n < 2) process.exit(0);
    fs.writeFileSync(resultPath, JSON.stringify({ status: 'success', summary: 'ok' }));
  `);
  const script = new URL('../run-workflow-steps.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const childEnv = { ...process.env };
  delete childEnv.DEVFLOW_CODEGEN_SESSION_FILE;
  delete childEnv.DEVFLOW_CODEGEN_HEARTBEAT_MS;
  delete childEnv.DEVFLOW_CODEGEN_MAX_RETRIES;
  delete childEnv.DEVFLOW_CODEGEN_RESULT_WAIT_MS;
  const r = spawnSync(process.execPath, [
    script, `--dir=${root}`, '--workflow=100_demo', `--cwd=${root}`, `--state=${stateFile}`,
  ], {
    encoding: 'utf8',
    env: {
      ...childEnv,
      DEVFLOW_CODEGEN_AGENT: process.execPath,
      DEVFLOW_CODEGEN_ARGS: `${agentScript} {prompt}`,
      DEVFLOW_AGENT_RESULT_PATH: resultFile,
      DEVFLOW_CODEGEN_IDLE_MS: '60000',
      DEVFLOW_CODEGEN_RESULT_WAIT_MS: '30',
    },
  });
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(calls.length, 4, '中途退出不写结果应被反复续跑，不得提前进入下一步');
    assert.match(calls[0].prompt, /STEP_A/);
    assert.equal(calls[0].session, '');
    assert.equal(calls[1].session, 'ses_mid');
    assert.match(calls[1].prompt, /最终结果|final result/i);
    assert.equal(calls[2].session, 'ses_mid');
    assert.match(calls[2].prompt, /最终结果|final result/i);
    assert.equal(calls[3].session, 'ses_mid');
    assert.match(calls[3].prompt, /STEP_B/);
    assert.ok(r.stdout.includes('重开同一会话'));
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.completedThrough, 1);
    assert.equal(state.status, 'done');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('run-workflow-steps：连接中断类失败会重置会话并自动重试当前步', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-transient-'));
  const wfDir = path.join(root, '100_demo');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'STEP_A');
  const callsFile = path.join(root, 'calls.jsonl');
  const stateFile = path.join(root, 'state.json');
  const agentScript = path.join(root, 'fake-agent.cjs');
  fs.writeFileSync(agentScript, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const si = args.indexOf('--session');
    const session = si >= 0 ? args[si + 1] : '';
    const prompt = args[args.length - 1];
    const calls = ${JSON.stringify(callsFile)};
    let n = 0; try { n = fs.readFileSync(calls, 'utf8').trim().split(/\\r?\\n/).length; } catch {}
    fs.appendFileSync(calls, JSON.stringify({ n, session, prompt }) + '\\n');
    if (n === 0) {
      console.log(JSON.stringify({ type: 'text', sessionID: 'ses_old', text: 'partial' }));
      console.error('Error: Transport: ECONNRESET: The socket connection was closed unexpectedly');
      process.exit(1);
    }
    console.log(JSON.stringify({ type: 'text', sessionID: 'ses_new', text: 'done' }));
  `);
  const script = new URL('../run-workflow-steps.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const childEnv = { ...process.env };
  delete childEnv.DEVFLOW_CODEGEN_SESSION_FILE;
  delete childEnv.DEVFLOW_CODEGEN_TRANSIENT_RETRIES;
  delete childEnv.DEVFLOW_CODEGEN_TRANSIENT_RETRY_DELAY_MS;
  const r = spawnSync(process.execPath, [
    script, `--dir=${root}`, '--workflow=100_demo', `--cwd=${root}`, `--state=${stateFile}`,
    '--transient-retries=2', '--transient-retry-delay-ms=10',
  ], {
    encoding: 'utf8',
    env: {
      ...childEnv,
      DEVFLOW_CODEGEN_AGENT: process.execPath,
      DEVFLOW_CODEGEN_ARGS: `${agentScript} {prompt}`,
      DEVFLOW_CODEGEN_IDLE_MS: '60000',
    },
  });
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.match(calls[0].prompt, /STEP_A/);
    assert.match(calls[1].prompt, /STEP_A/, '重试应重新执行当前步骤而不是跳过');
    assert.equal(calls[1].session, '', '连接中断重试应重置会话');
    assert.match(r.stderr, /连接中断.*重试 1\/2/);
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.status, 'done');
    assert.equal(state.completedThrough, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runAgentStep：监控 nudge 文件写入后立即要求 Agent 继续执行', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-nudge-'));
  const first = path.join(dir, 'first.js');
  const retry = path.join(dir, 'retry.js');
  const nudgeFile = path.join(dir, 'continue-nudge.json');
  fs.writeFileSync(first, 'console.log("first-run"); setTimeout(() => {}, 10000);\n', 'utf8');
  fs.writeFileSync(retry, 'console.log("continued-by-nudge"); process.exit(0);\n', 'utf8');
  const chunks = [];
  const out = { write: (c) => { chunks.push(String(c)); return true; } };
  const err = { write: () => true };
  const timer = setTimeout(() => {
    try { fs.writeFileSync(nudgeFile, JSON.stringify({ at: Date.now() }), 'utf8'); } catch { /* ignore */ }
  }, 300);
  try {
    const r = await runAgentStep({
      agent: process.execPath, args: [first], retryArgs: [retry], cwd: dir, label: '第 1 步',
      idleMs: 0, maxRestarts: 2, out, err, nudgeFile,
    });
    assert.equal(r.status, 0);
    assert.equal(r.restarts, 1);
    const text = chunks.join('');
    assert.ok(text.includes('收到监控继续执行提示'));
    assert.ok(text.includes('continued-by-nudge'));
  } finally {
    clearTimeout(timer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runAgentStep：空闲超时自动重启同一步直到完成', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-idle-'));
  const counter = path.join(dir, 'count.txt');
  const script = `
    const fs = require('node:fs');
    const f = ${JSON.stringify(counter)};
    let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
    n += 1; fs.writeFileSync(f, String(n));
    if (n === 1) { console.log('first-run'); setTimeout(() => {}, 10000); }
    else { console.log('second-run'); process.exit(0); }
  `;
  const chunks = [];
  const out = { write: (c) => { chunks.push(String(c)); return true; } };
  const err = { write: () => true };
  try {
    const r = await runAgentStep({
      agent: process.execPath, args: ['-e', script], cwd: dir, label: '第 1 步',
      // 留足余量：整套测试并行运行时子进程启动可能超过 150ms，过小会误杀首轮进程导致偶发失败。
      idleMs: 800, maxRestarts: 2, out, err,
    });
    assert.equal(r.status, 0);
    assert.equal(r.restarts, 1);
    assert.equal(fs.readFileSync(counter, 'utf8').trim(), '2');
    assert.ok(chunks.join('').includes('空闲超时'));
    assert.ok(chunks.join('').includes('second-run'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
