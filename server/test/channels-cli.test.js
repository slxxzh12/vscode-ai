import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'server', 'channels', 'queue-cli.mjs');

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        srv.last = { method: req.method, url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, task: { id: 't_1' } }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

test('queue-cli：用注入的通道令牌调用 agent 任务接口', async () => {
  const { srv, port } = await startServer();
  try {
    const res = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, '--name', '聊天的任务', '--prompt', '写周报', '--once', '--run'], {
        env: { ...process.env, DEVFLOW_CHANNELS_API: `http://127.0.0.1:${port}`, DEVFLOW_CHANNEL_TOKEN: 'ch_tok' },
      });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (c) => { stdout += String(c); });
      child.stderr.on('data', (c) => { stderr += String(c); });
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(srv.last.method, 'POST');
    assert.equal(srv.last.url, '/api/scheduler/agent/tasks');
    assert.equal(srv.last.headers['x-df-channel-token'], 'ch_tok');
    assert.equal(srv.last.body.type, 'ai');
    assert.equal(srv.last.body.ai.prompt, '写周报');
    assert.equal(srv.last.body.once, true);
    assert.equal(srv.last.body.run, true);
    assert.equal(JSON.parse(res.stdout.trim()).task.id, 't_1');
  } finally { srv.close(); }
});
