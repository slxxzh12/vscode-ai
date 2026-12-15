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
import { setLocale } from '../i18n.js';

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {};
  setTimeout(() => { c.stdout.emit('data', 'ok'); c.emit('close', 0); }, 0);
  return c;
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-serve-'));
  const pluginRoot = path.join(root, 'plugins');
  const p = path.join(pluginRoot, 'hello');
  fs.mkdirSync(path.join(p, 'workflow'), { recursive: true });
  fs.writeFileSync(path.join(p, 'manifest.json'), JSON.stringify({ name: 'Hello', workflow: 'workflow/prompt.md', fields: [{ key: 'x', label: 'X', type: 'text', required: true }] }));
  fs.writeFileSync(path.join(p, 'workflow', 'prompt.md'), 'PROMPT');
  const auth = createAuth({ dir: path.join(root, 'auth') });
  const runner = createAiSiteRunner({ runsDir: path.join(root, 'runs'), resolveBin: () => 'opencode', spawnFn: () => fakeChild() });
  return { root, pluginRoot, auth, runner };
}

function createToken(auth, employeeId, username = employeeId) {
  auth.createUser({ employeeId, username });
  return auth.issueToken(employeeId);
}

function listen(handler) {
  const srv = http.createServer((req, res) => handler(req, res));
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port })));
}

test('serve：未登录跳登录页，统一 token 登录后下发 cookie 并可执行', async () => {
  setLocale('zh-CN');
  const { pluginRoot, auth, runner } = setup();
  const config = { pluginRoot, requireAuth: true, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console });
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    serve.handle(req, res, url, { base: '' });
  });
  try {
    const r1 = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' });
    assert.equal(r1.status, 200);
    assert.match(await r1.text(), /name="token"/);

    const tk = createToken(auth, 'alice');
    const r2 = await fetch(`http://127.0.0.1:${port}/__login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `token=${encodeURIComponent(tk.jwt)}`,
    });
    assert.equal(r2.status, 302);
    const cookie = String(r2.headers.get('set-cookie')).split(';')[0];

    const r3 = await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie } });
    assert.match(await r3.text(), /Hello/);

    const r4 = await fetch(`http://127.0.0.1:${port}/__api/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ plugin: 'hello', values: { x: '1' } }),
    });
    assert.equal(r4.status, 200);
    const j = await r4.json();
    assert.ok(j.runId);
    assert.equal(auth.listUsers()[0].uses, 1);
    // 运行记录的用户名来自统一用户 username
    assert.equal(runner.getRun(j.runId).user, 'alice');
  } finally { srv.close(); }
});

test('serve：?access=<token> 可直接登录', async () => {
  setLocale('zh-CN');
  const { pluginRoot, auth, runner } = setup();
  const config = { pluginRoot, requireAuth: true, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console });
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    serve.handle(req, res, url, { base: '' });
  });
  try {
    const tk = createToken(auth, 'bob');
    const r = await fetch(`http://127.0.0.1:${port}/?access=${encodeURIComponent(tk.jwt)}`, { redirect: 'manual' });
    assert.equal(r.status, 302);
    assert.match(String(r.headers.get('set-cookie')), /df_ai_auth=/);
  } finally { srv.close(); }
});

test('serve: built run page and its assets', async () => {
  setLocale('zh-CN');
  const { pluginRoot, auth, runner } = setup();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-webdist-'));
  const webDist = path.join(root, 'webdist');
  fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(webDist, 'ai-run.html'), '<!doctype html><div id="app">AI_RUN_MARK</div>');
  fs.writeFileSync(path.join(webDist, 'assets', 'x.js'), 'console.log(1)');
  const config = { pluginRoot, requireAuth: false, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console, webDist });
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    serve.handle(req, res, url, { base: '' });
  });
  try {
    const run = runner.createRun({ pluginName: 'hello', pluginDir: path.join(pluginRoot, 'hello'), workflowPath: path.join(pluginRoot, 'hello', 'workflow', 'prompt.md'), values: {}, user: '' });
    const page = await fetch(`http://127.0.0.1:${port}/__run/${run.id}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /AI_RUN_MARK/);
    const asset = await fetch(`http://127.0.0.1:${port}/assets/x.js`);
    assert.equal(asset.status, 200);
    assert.equal(await asset.text(), 'console.log(1)');
    const missing = await fetch(`http://127.0.0.1:${port}/assets/nope.js`);
    assert.equal(missing.status, 404);
  } finally { srv.close(); }
});

test('serve: run meta and run terminal page', async () => {
  setLocale('zh-CN');
  const { pluginRoot, auth, runner } = setup();
  const config = { pluginRoot, requireAuth: false, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console });
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    serve.handle(req, res, url, { base: '' });
  });
  try {
    const run = runner.createRun({ pluginName: 'hello', pluginDir: path.join(pluginRoot, 'hello'), workflowPath: path.join(pluginRoot, 'hello', 'workflow', 'prompt.md'), values: {}, user: '' });
    await new Promise((r) => setTimeout(r, 20));
    const meta = await fetch(`http://127.0.0.1:${port}/__api/runs/${run.id}`).then((x) => x.json());
    assert.equal(meta.status, 'success');
    assert.equal(meta.log, 'ok');
    const page = await fetch(`http://127.0.0.1:${port}/__run/${run.id}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /id="term"/);
    const missing = await fetch(`http://127.0.0.1:${port}/__run/nope`);
    assert.equal(missing.status, 404);
  } finally { srv.close(); }
});

test('serve：token 错误、过期或被吊销则不登录', async () => {
  setLocale('zh-CN');
  const { pluginRoot, auth, runner } = setup();
  const config = { pluginRoot, requireAuth: true, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console });
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    serve.handle(req, res, url, { base: '' });
  });
  try {
    const tk = createToken(auth, 'bob');
    const bad = await fetch(`http://127.0.0.1:${port}/__login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'token=wrong',
    });
    assert.equal(bad.status, 401);

    auth.revokeUser('bob');
    const revoked = await fetch(`http://127.0.0.1:${port}/__login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `token=${encodeURIComponent(tk.jwt)}`,
    });
    assert.equal(revoked.status, 401);
  } finally { srv.close(); }
});

test('serve：路径遍历 output 文件被拒绝', async () => {
  setLocale('zh-CN');
  const { pluginRoot, auth, runner } = setup();
  const config = { pluginRoot, requireAuth: false, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console });
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    serve.handle(req, res, url, { base: '' });
  });
  try {
    const run = runner.createRun({ pluginName: 'hello', pluginDir: path.join(pluginRoot, 'hello'), workflowPath: path.join(pluginRoot, 'hello', 'workflow', 'prompt.md'), values: {}, user: '' });
    const r = await fetch(`http://127.0.0.1:${port}/__api/runs/${run.id}/file?path=${encodeURIComponent('../run.json')}`);
    assert.equal(r.status, 400);
  } finally { srv.close(); }
});
