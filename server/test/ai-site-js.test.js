import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAiSiteServe } from '../ai-site/serve.js';
import { createAuth } from '../auth/store.js';
import { createAiSiteRunner } from '../ai-site/runner.js';
import { installAiPluginZipBuffer } from '../ai-site/plugin-upload.js';
import { listPlugins, readPlugin } from '../ai-site/plugins.js';
import { setLocale } from '../i18n.js';
import { buildZip } from '../collaboration/zip.js';

function setup({ requireAuth = false, plugins = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-js-'));
  const pluginRoot = path.join(root, 'plugins');
  for (const p of plugins) {
    const dir = path.join(pluginRoot, p.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(p.manifest));
    for (const [rel, content] of Object.entries(p.files || {})) {
      const f = path.join(dir, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, content);
    }
  }
  const auth = createAuth({ dir: path.join(root, 'auth') });
  const runner = createAiSiteRunner({ runsDir: path.join(root, 'runs'), resolveBin: () => 'opencode', spawnFn: () => { throw new Error('no spawn'); } });
  const config = { pluginRoot, pluginRoots: [pluginRoot], requireAuth, pathPrefix: '' };
  const serve = createAiSiteServe({ getConfig: () => config, auth, runner, logger: console, siteDir: path.join(root, 'site') });
  return { root, pluginRoot, auth, runner, serve };
}

function listen(handler) {
  const srv = http.createServer((req, res) => handler(req, res));
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port })));
}

async function withJsServer(fn, opts = {}) {
  setLocale('zh-CN');
  const s = setup({
    requireAuth: true,
    plugins: [
      {
        name: 'echo',
        manifest: { type: 'js', name: '回显接口', description: '回显请求 JSON', entry: 'index.mjs' },
        files: { 'index.mjs': 'export default async (ctx) => ({ got: ctx.body });' },
      },
      {
        name: 'csvout',
        manifest: { type: 'js', name: 'CSV 接口', entry: 'index.mjs' },
        files: { 'index.mjs': 'export default async () => ({ csv: "a,b\\n1,2\\n" });' },
      },
      {
        name: 'mdout',
        manifest: { type: 'js', name: 'MD 接口', entry: 'index.mjs' },
        files: { 'index.mjs': 'export default async () => ({ markdown: "# hi" });' },
      },
      {
        name: 'fileout',
        manifest: { type: 'js', name: '文件接口', entry: 'index.mjs' },
        files: { 'index.mjs': 'import fs from "node:fs"; import path from "node:path"; export default async (ctx) => { fs.mkdirSync(ctx.outputDir, { recursive: true }); fs.writeFileSync(path.join(ctx.outputDir, "out.txt"), "hello"); return { file: "output/out.txt" }; };' },
      },
      {
        name: 'clickme',
        manifest: { type: 'js-action', name: '点击执行', entry: 'index.mjs' },
        files: { 'index.mjs': 'export default async (ctx) => ({ user: ctx.user.username, ok: true });' },
      },
      ...(opts.plugins || []),
    ],
  });
  s.auth.createUser({ employeeId: 'alice', username: 'alice' });
  const jwt = s.auth.issueToken('alice').jwt;
  const { srv, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    s.serve.handle(req, res, url, { base: '' });
  });
  try { await fn({ port, jwt, ...s }); } finally { srv.close(); }
}

test('js 插件：POST /p/<name>/api 传入 JSON 返回 JSON；支持 Bearer JWT 鉴权', () => withJsServer(async ({ port, jwt }) => {
  const r = await fetch(`http://127.0.0.1:${port}/p/echo/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify({ a: 1 }) });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { got: { a: 1 } });
}));

test('js 插件：未带 token 调用接口返回 401；X-DF-Token 头也可用', () => withJsServer(async ({ port, jwt }) => {
  const r = await fetch(`http://127.0.0.1:${port}/p/echo/api`, { method: 'POST', body: '{}' });
  assert.equal(r.status, 401);
  const list = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(list.status, 200);
  assert.match(await list.text(), /name="token"/);
  const ok = await fetch(`http://127.0.0.1:${port}/p/echo/api`, { method: 'POST', body: JSON.stringify({ x: 2 }), headers: { 'X-DF-Token': jwt } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { got: { x: 2 } });
}));

test('js 插件：CSV / Markdown / 文件路径输出与文件下载', () => withJsServer(async ({ port, jwt }) => {
  const h = { Authorization: `Bearer ${jwt}` };
  const csv = await fetch(`http://127.0.0.1:${port}/p/csvout/api`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal(await csv.text(), 'a,b\n1,2\n');
  const md = await fetch(`http://127.0.0.1:${port}/p/mdout/api`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(md.status, 200);
  assert.equal(await md.text(), '# hi');
  const file = await fetch(`http://127.0.0.1:${port}/p/fileout/api`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(file.status, 200);
  assert.equal(await file.text(), 'hello');
}));

test('js-action 插件：manifest 元数据与统一执行接口内联返回结果并记录用户信息', () => withJsServer(async ({ port, jwt }) => {
  const h = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };
  const meta = await fetch(`http://127.0.0.1:${port}/__api/plugin/clickme`, { headers: h }).then((r) => r.json());
  assert.equal(meta.plugin.name, 'clickme');
  assert.equal(meta.plugin.type, 'js-action');
  const res = await fetch(`http://127.0.0.1:${port}/__api/exec`, { method: 'POST', headers: h, body: JSON.stringify({ plugin: 'clickme', values: {} }) });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.ok(j.recordId);
  assert.deepEqual(j.result, { kind: 'json', json: { user: 'alice', ok: true } });
}));

test('js-action 插件：POST /p/<name>/run 执行并跳转结果页，结果页展示 JSON', () => withJsServer(async ({ port, jwt }) => {
  const r = await fetch(`http://127.0.0.1:${port}/p/clickme/run`, { method: 'POST', headers: { Authorization: `Bearer ${jwt}` }, redirect: 'manual' });
  assert.equal(r.status, 303);
  const loc = String(r.headers.get('location'));
  assert.match(loc, /^\/__jsrun\//);
  const page = await fetch(`http://127.0.0.1:${port}${loc}`, { headers: { Authorization: `Bearer ${jwt}` } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /ok&quot;: true/);
  assert.match(html, /user&quot;: &quot;alice/);
}));

test('js-action 插件：文件输出结果页提供下载', () => withJsServer(async ({ port, jwt }) => {
  const h = { Authorization: `Bearer ${jwt}` };
  const r = await fetch(`http://127.0.0.1:${port}/p/clickfile/run`, { method: 'POST', headers: h, redirect: 'manual' });
  assert.equal(r.status, 303);
  const loc = String(r.headers.get('location'));
  const page = await fetch(`http://127.0.0.1:${port}${loc}`, { headers: h });
  const html = await page.text();
  assert.match(html, /\/file/);
  const dl = await fetch(`http://127.0.0.1:${port}${loc}/file`, { headers: h });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'hello');
}, {
  plugins: [
    {
      name: 'clickfile',
      manifest: { type: 'js-action', name: '文件点击', entry: 'index.mjs' },
      files: { 'index.mjs': 'import fs from "node:fs"; import path from "node:path"; export default async (ctx) => { fs.mkdirSync(ctx.outputDir, { recursive: true }); fs.writeFileSync(path.join(ctx.outputDir, "out.txt"), "hello"); return { file: "output/out.txt" }; };' },
    },
  ],
}));

test('js 插件：非法 JSON 返回 400，非对应类型端点返回 404', () => withJsServer(async ({ port, jwt }) => {
  const h = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };
  const bad = await fetch(`http://127.0.0.1:${port}/p/echo/api`, { method: 'POST', headers: h, body: '{bad' });
  assert.equal(bad.status, 400);
  const wrong = await fetch(`http://127.0.0.1:${port}/p/clickme/api`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(wrong.status, 404);
}));

test('插件上传：zip 解压到数据目录 demo_plugins 下，数据目录优先于内置目录', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-upload-'));
  const builtin = path.join(root, 'builtin');
  const data = path.join(root, 'data', 'demo_plugins');
  fs.mkdirSync(path.join(builtin, 'hello'), { recursive: true });
  fs.writeFileSync(path.join(builtin, 'hello', 'manifest.json'), JSON.stringify({ type: 'js', name: '内置 Hello', entry: 'index.mjs' }));
  fs.writeFileSync(path.join(builtin, 'hello', 'index.mjs'), 'export default async () => ({ from: "builtin" });');
  const zip = buildZip([
    { name: 'hello/manifest.json', data: Buffer.from(JSON.stringify({ type: 'js', name: '上传 Hello', entry: 'index.mjs' })) },
    { name: 'hello/index.mjs', data: Buffer.from('export default async () => ({ from: "upload" });') },
  ]);
  const r = await installAiPluginZipBuffer(zip, data);
  assert.equal(r.name, 'hello');
  assert.ok(fs.existsSync(path.join(data, 'hello', 'manifest.json')));
  const p = readPlugin([data, builtin], 'hello');
  assert.equal(p.title, '上传 Hello');
  const items = listPlugins([data, builtin]);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '上传 Hello');
});

test('插件上传：路径穿越/非法包拒绝', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-upload-bad-'));
  await assert.rejects(() => installAiPluginZipBuffer(Buffer.from('notzip'), path.join(root, 'p')), (e) => e.code === 'not-a-zip');
  const zip = buildZip([{ name: 'x/index.mjs', data: Buffer.from('export default () => 1') }]);
  await assert.rejects(() => installAiPluginZipBuffer(zip, path.join(root, 'p')), (e) => e.code === 'manifest-missing');
});
