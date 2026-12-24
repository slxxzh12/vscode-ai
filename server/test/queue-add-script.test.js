import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, '.opencode', 'skills', 'void_queue_task', 'scripts', 'queue-add.mjs');

function freePortServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        srv.last = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, task: { id: 't_1' }, job: { jobId: 'j_child' } }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

function runScript(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('queue-add 脚本读取作业环境变量并调用 agent 任务接口', async () => {
  const { srv, port } = await freePortServer();
  try {
    const res = await runScript(SCRIPT, ['--name', 'skill-task', '--prompt', 'hello world', '--once', '--run'], {
      DEVFLOW_JOB_ID: 'j_parent',
      DEVFLOW_JOB_TOKEN: 'tk_abc',
      DEVFLOW_JOB_CALLBACK: `http://127.0.0.1:${port}/api/scheduler/jobs/j_parent/callback`,
    });
    assert.equal(res.code, 0, res.stderr);
    assert.ok(srv.last, 'should receive request');
    assert.equal(srv.last.method, 'POST');
    assert.equal(srv.last.url, '/api/scheduler/agent/tasks');
    assert.equal(srv.last.headers['x-df-job-id'], 'j_parent');
    assert.equal(srv.last.headers['x-df-job-token'], 'tk_abc');
    assert.equal(srv.last.body.name, 'skill-task');
    assert.equal(srv.last.body.type, 'ai');
    assert.equal(srv.last.body.ai.source, 'prompt');
    assert.equal(srv.last.body.ai.prompt, 'hello world');
    assert.equal(srv.last.body.once, true);
    assert.equal(srv.last.body.run, true);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.ok, true);
    assert.equal(out.task.id, 't_1');
  } finally { srv.close(); }
});

test('queue-add 脚本支持 --json 原样提交任意类型任务并按调度创建', async () => {
  const { srv, port } = await freePortServer();
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-add-'));
    const file = path.join(tmp, 'task.json');
    fs.writeFileSync(file, JSON.stringify({
      name: 'gen', type: 'codegen', codegen: { us: 'US000001', docsDir: 'd', codeDir: 'c' },
      schedule: { mode: 'interval', interval: { every: 2, unit: 'hour' } },
    }), 'utf8');
    const res = await runScript(SCRIPT, ['--json-file', file], {
      DEVFLOW_JOB_ID: 'j_parent',
      DEVFLOW_JOB_TOKEN: 'tk_abc',
      DEVFLOW_JOB_CALLBACK: `http://127.0.0.1:${port}/api/scheduler/jobs/j_parent/callback`,
    });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(srv.last.body.type, 'codegen');
    assert.deepEqual(srv.last.body.codegen, { us: 'US000001', docsDir: 'd', codeDir: 'c' });
    assert.equal(srv.last.body.schedule.interval.every, 2);
  } finally { srv.close(); }
});

test('queue-add 脚本缺少作业环境变量时明确报错退出', async () => {
  const env = { ...process.env };
  delete env.DEVFLOW_JOB_ID; delete env.DEVFLOW_JOB_TOKEN; delete env.DEVFLOW_JOB_CALLBACK;
  const res = await new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, '--prompt', 'x'], { env });
    let stderr = '';
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('close', (code) => resolve({ code, stderr }));
  });
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /DEVFLOW_JOB_TOKEN|DEVFLOW_JOB_CALLBACK/);
});
