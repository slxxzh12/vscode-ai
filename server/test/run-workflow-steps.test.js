import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSteps, runAgentStep, extractSessionId } from '../run-workflow-steps.mjs';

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

test('extractSessionId：只认 JSON 事件行，忽略正文/测试源码片段', () => {
  assert.equal(extractSessionId('{"type":"text","sessionID":"ses_a"}\n'), 'ses_a');
  assert.equal(extractSessionId('{"sessionId":"ses_b"}'), 'ses_b');
  assert.equal(extractSessionId('plain text'), '');
  assert.equal(extractSessionId(`  assert.equal(extractSessionId('{"type":"text","sessionID":"ses_a"}\\n'), 'ses_a');`), '');
  assert.equal(extractSessionId('log: {"sessionID":"ses_fake"} inline'), '');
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
    assert.equal(calls[1].session, 'ses_first');
    assert.match(calls[1].prompt, /STEP_B/);
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.total, 2);
    assert.equal(state.completedThrough, 1);
    assert.equal(state.sessionId, 'ses_first');
    assert.equal(state.status, 'done');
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
