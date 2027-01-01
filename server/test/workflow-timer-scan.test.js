import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_SRC = fileURLToPath(new URL('../../.opencode/workflows_timer/zh-CN/200_开发工作流【Every：15s】【Clean：30m】/100_检查并加任务.js', import.meta.url));

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function mkUs(root, rel, done) {
  const d = path.join(root, rel);
  fs.mkdirSync(d, { recursive: true });
  if (done !== undefined) fs.writeFileSync(path.join(d, 'void.done'), done, 'utf8');
}

// 把脚本复制到临时目录（配套 pull:false 的参数文件，避免测试触碰真实文档仓的 git）。
function prepareScript() {
  const dir = tmp('wtimer-script-');
  fs.copyFileSync(SCRIPT_SRC, path.join(dir, '100_检查并加任务.js'));
  fs.writeFileSync(path.join(dir, '000_参数配置.md'), '# test\npull: false\nenqueue: true\n', 'utf8');
  return path.join(dir, '100_检查并加任务.js');
}

function startStub({ pipelines, state, isLeader = true }) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const send = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && u.pathname === '/api/scheduler/leader') return send({ isLeader });
    if (req.method === 'GET' && u.pathname === '/api/pipeline/pipelines') return send({ activeId: 'repo_a', pipelines });
    if (req.method === 'GET' && u.pathname === '/api/pipeline/state') return send({ solutionDir: '', items: state[u.searchParams.get('id')] || {} });
    if (req.method === 'POST' && u.pathname === '/api/pipeline/run') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => { calls.push(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); send({ ok: true }); });
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls })));
}

function runScript(scriptFile, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptFile, `--port=${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('15s 检测脚本：按 detectStartDate 过滤、跳过 success 标记与 pending/running，失败项冷却后继续续接', async () => {
  const docs = tmp('wtimer-docs-');
  mkUs(docs, 'F0001-特性/US000001-20260101-旧方案', 'status=success\n');
  mkUs(docs, 'F0001-特性/US000002-20261216-当天方案');
  mkUs(docs, 'US000003-20261217-直接方案', 'status=failed\n');
  mkUs(docs, 'US000004-20261215-早于开始');
  mkUs(docs, 'US000005-20261216-运行中');
  mkUs(docs, 'US000006-20261216-状态失败达到上限');
  mkUs(docs, 'US000007-20261216-等待重试');
  mkUs(docs, 'US000008-20261216-状态成功无标记');
  mkUs(docs, 'US000009-20261216-状态失败可重试');
  mkUs(docs, 'US000010-20261216-刚失败冷却中');

  const pipelines = [
    { id: 'repo_a', name: 'A', solutionDir: docs, codeDir: docs, config: { watch: true, autoDev: true, baseBranch: 'master', detectStartDate: '2026-12-16' } },
    // 未开启监控的流水线不扫描
    { id: 'repo_off', name: 'Off', solutionDir: docs, codeDir: docs, config: { watch: false, autoDev: true, baseBranch: 'master', detectStartDate: '2026-01-01' } },
  ];
  const state = {
    repo_a: {
      'US000005-20261216-运行中': { status: 'running' },
      'US000006-20261216-状态失败达到上限': { status: 'failed', attempts: 3, error: 'ai-failed', finishedAt: 1 },
      'US000007-20261216-等待重试': { status: 'pending' },
      'US000008-20261216-状态成功无标记': { status: 'success' },
      'US000009-20261216-状态失败可重试': { status: 'failed', attempts: 1, error: 'ai-failed', finishedAt: 1 },
      'US000010-20261216-刚失败冷却中': { status: 'failed', attempts: 1, error: 'ai-failed', finishedAt: Date.now() },
    },
  };
  const { server, port, calls } = await startStub({ pipelines, state });
  try {
    const r = await runScript(prepareScript(), port);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const us = calls.filter((c) => c.id === 'repo_a').map((c) => c.us).sort();
    assert.deepEqual(us, [
      'F0001-特性/US000002-20261216-当天方案',
      'US000003-20261217-直接方案',
      'US000008-20261216-状态成功无标记',
      'US000009-20261216-状态失败可重试',
    ].sort());
    // 新检测脚本不传 head，避免继续写 offset 提交
    assert.equal(calls.every((c) => c.head === undefined), true);
    assert.equal(calls.some((c) => c.id === 'repo_off'), false, '未开启监控的流水线不应入队');
    const skippedDone = path.join(docs, 'US000004-20261215-早于开始', 'void.done');
    assert.ok(fs.existsSync(skippedDone), '早于检测开始时间的方案应写 void.done 跳过标记');
    const skippedTxt = fs.readFileSync(skippedDone, 'utf8');
    assert.match(skippedTxt, /status=success/);
    assert.match(skippedTxt, /skipped=true/);
  } finally {
    server.close();
    fs.rmSync(docs, { recursive: true, force: true });
  }
});

test('15s 检测脚本：非 Leader 直接退出，不做扫描也不入队', async () => {
  const docs = tmp('wtimer-docs-nonleader-');
  mkUs(docs, 'US000001-20261216-当天方案');
  const pipelines = [
    { id: 'repo_a', name: 'A', solutionDir: docs, codeDir: docs, config: { watch: true, autoDev: true, baseBranch: 'master', detectStartDate: '2026-12-16' } },
  ];
  const { server, port, calls } = await startStub({ pipelines, state: {}, isLeader: false });
  try {
    const r = await runScript(prepareScript(), port);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /not-leader/);
    assert.deepEqual(calls, []);
  } finally {
    server.close();
    fs.rmSync(docs, { recursive: true, force: true });
  }
});

test('15s 检测脚本：带时分秒的开始时间按方案更新时间过滤', async () => {
  const docs = tmp('wtimer-docs-ts-');
  const mkTimed = (rel, ms) => {
    mkUs(docs, rel);
    const d = path.join(docs, rel);
    const f = path.join(d, 'a.md');
    fs.writeFileSync(f, 'x', 'utf8');
    const sec = ms / 1000;
    fs.utimesSync(f, sec, sec);
    fs.utimesSync(d, sec, sec);
  };
  mkTimed('US000001-20261228-早方案', new Date(2026, 11, 28, 9, 0, 0, 0).getTime());
  mkTimed('US000002-20261201-晚更新方案', new Date(2026, 11, 28, 11, 0, 0, 0).getTime());
  const pipelines = [
    { id: 'repo_a', name: 'A', solutionDir: docs, codeDir: docs, config: { watch: true, autoDev: true, baseBranch: 'master', detectStartDate: '2026-12-28 10:30:26' } },
  ];
  const { server, port, calls } = await startStub({ pipelines, state: {} });
  try {
    const r = await runScript(prepareScript(), port);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    assert.deepEqual(calls.map((c) => c.us), ['US000002-20261201-晚更新方案']);
  } finally {
    server.close();
    fs.rmSync(docs, { recursive: true, force: true });
  }
});

test('15s 检测脚本：目录不存在或方案都被完成/状态跳过时不入队', async () => {
  const docs = tmp('wtimer-docs-empty-');
  mkUs(docs, 'US000001-20261216-已完成', 'status=success\n');
  const pipelines = [
    { id: 'repo_a', name: 'A', solutionDir: docs, codeDir: docs, config: { watch: true, autoDev: true, baseBranch: 'master', detectStartDate: '2026-12-16' } },
    { id: 'repo_missing', name: 'M', solutionDir: path.join(docs, 'nope'), codeDir: docs, config: { watch: true, autoDev: true, baseBranch: 'master', detectStartDate: '2026-12-16' } },
  ];
  const { server, port, calls } = await startStub({ pipelines, state: {} });
  try {
    const r = await runScript(prepareScript(), port);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    assert.deepEqual(calls, []);
  } finally {
    server.close();
    fs.rmSync(docs, { recursive: true, force: true });
  }
});
