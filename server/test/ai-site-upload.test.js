import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createAiSiteServe } from '../ai-site/serve.js';
import { createAuth } from '../auth/store.js';
import { createAiSiteRunner } from '../ai-site/runner.js';

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {};
  setTimeout(() => { c.stdout.emit('data', 'done'); c.emit('close', 0); }, 10);
  return c;
}

test('工作流插件：上传 file 字段保存到 run 目录并写入 input.json，注入 DEVFLOW_API_BASE', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-upload-'));
  const pluginRoot = path.join(root, 'plugins');
  const pdir = path.join(pluginRoot, 'uploader');
  fs.mkdirSync(path.join(pdir, 'workflow'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'manifest.json'), JSON.stringify({
    name: '上传测试', workflow: 'workflow/workflow.md',
    fields: [{ key: 'planZip', label: '方案 zip', type: 'file', required: true, accept: '.zip' }],
  }));
  fs.writeFileSync(path.join(pdir, 'workflow', 'workflow.md'), 'PROMPT');
  const runsDir = path.join(root, 'runs');
  let captured = null;
  const runner = createAiSiteRunner({
    runsDir, resolveBin: () => 'opencode',
    spawnFn: (bin, args, opts) => { captured = { bin, args, opts }; return fakeChild(); },
  });
  const auth = createAuth({ dir: path.join(root, 'auth') });
  const serve = createAiSiteServe({
    getConfig: () => ({ pluginRoot, pluginRoots: [pluginRoot], requireAuth: false, pathPrefix: '' }),
    auth, runner, logger: console, siteDir: path.join(root, 'site'), apiBase: 'http://127.0.0.1:33333',
  });
  const srv = http.createServer((rq, rs) => { const url = new URL(rq.url, 'http://x'); serve.handle(rq, rs, url, { base: '' }); });
  const port = await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)));
  try {
    const zip = Buffer.from('PK\x03\x04fake-zip');
    const res = await fetch(`http://127.0.0.1:${port}/__api/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin: 'uploader', values: {}, files: { planZip: { name: 'plan.zip', data: zip.toString('base64') } } }),
    });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.ok(j.runId);
    const runDir = path.join(runsDir, j.runId);
    const input = JSON.parse(fs.readFileSync(path.join(runDir, 'input.json'), 'utf8'));
    assert.equal(input.planZip, 'uploads/planZip-plan.zip');
    assert.deepEqual(fs.readFileSync(path.join(runDir, input.planZip)), zip);
    assert.equal(captured.opts.env.DEVFLOW_API_BASE, 'http://127.0.0.1:33333');

    const miss = await fetch(`http://127.0.0.1:${port}/__api/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin: 'uploader', values: {} }),
    });
    assert.equal(miss.status, 400);
    assert.deepEqual(await miss.json(), { error: 'required', fields: ['planZip'] });
  } finally { srv.close(); }
});
