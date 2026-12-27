import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, '.opencode', 'skills', 'send_mail', 'scripts', 'send.mjs');

function startServer() {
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
        res.end(JSON.stringify({ ok: true, channel: 'email', conversationId: 'u@example.com', attachments: srv.last.body.attachments.length }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

function runScript(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('send_mail skill 脚本：读取会话环境变量，提交标题/正文/本地附件绝对路径', async () => {
  const { srv, port } = await startServer();
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'send-mail-'));
    const att = path.join(dir, 'report.pdf');
    fs.writeFileSync(att, 'pdf-bytes');
    const bodyFile = path.join(dir, 'body.md');
    fs.writeFileSync(bodyFile, '# 正文\n\n来自文件');
    const res = await runScript(
      ['--title', '周报', '--body-file', bodyFile, '--attachment', att],
      { DEVFLOW_CHANNELS_API: `http://127.0.0.1:${port}`, DEVFLOW_CHANNEL_TOKEN: 'tk_channel' },
    );
    assert.equal(res.code, 0, res.stderr);
    assert.ok(srv.last);
    assert.equal(srv.last.method, 'POST');
    assert.equal(srv.last.url, '/api/channels/agent/send');
    assert.equal(srv.last.headers['x-df-channel-token'], 'tk_channel');
    assert.equal(srv.last.body.title, '周报');
    assert.equal(srv.last.body.body, '# 正文\n\n来自文件');
    assert.deepEqual(srv.last.body.attachments, [att]);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.ok, true);
    assert.equal(out.attachments, 1);
  } finally { srv.close(); }
});

test('send_mail skill 脚本：缺少通道上下文或附件不存在时明确报错', async () => {
  const env = { ...process.env };
  delete env.DEVFLOW_CHANNELS_API;
  delete env.DEVFLOW_CHANNEL_TOKEN;
  const noCtx = await runScript(['--title', 'x'], env);
  assert.notEqual(noCtx.code, 0);
  assert.match(noCtx.stderr, /DEVFLOW_CHANNELS_API|DEVFLOW_CHANNEL_TOKEN/);

  const res = await runScript(['--title', 'x', '--attachment', path.join(os.tmpdir(), 'df-no-such-file-999.pdf')], {
    DEVFLOW_CHANNELS_API: 'http://127.0.0.1:1',
    DEVFLOW_CHANNEL_TOKEN: 'tk',
  });
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /attachment not found/);
});
