import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import yauzl from 'yauzl';
import { createNavicatCrypto } from '../navicat-crypto.js';
import { createNavicatStore } from '../navicat-store.js';
import { buildNcx, connectionString } from '../navicat-ncx.js';
import { createNavicatMount } from '../navicat-mount.js';
import { createNavicatHistory } from '../navicat-history.js';

function fakeExec() {
  const calls = [];
  return {
    calls,
    isWrite: (p, s) => String(s).trim().toUpperCase().startsWith('INSERT'),
    exec: async (p, pw, sql) => {
      calls.push({ type: p.type, password: pw, sql, database: p.database });
      return { columns: ['a'], rows: [[1]], affected: null, truncated: false, durationMs: 3 };
    },
    test: async (p, pw) => { calls.push({ test: p.type, password: pw }); return { ok: true }; },
    listDatabases: async (p) => { calls.push({ schema: 'databases', type: p.type }); return ['db1', 'db2']; },
    listTables: async (p, pw, db) => { calls.push({ schema: 'tables', db }); return ['t1', 't2']; },
  };
}

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvhttp-'));
  const store = createNavicatStore({ file: path.join(dir, 'void.db'), crypto: createNavicatCrypto({ keyFile: path.join(dir, '.key') }) });
  const exec = fakeExec();
  const mount = createNavicatMount({
    store, exec, ncx: { buildNcx, connectionString },
    ...(opts.pickFile ? { pickFile: opts.pickFile } : {}),
    ...(opts.exporter ? { exporter: opts.exporter } : {}),
    ...(opts.history ? { history: opts.history } : {}),
  });
  const server = http.createServer((req, res) => mount(req, res, new URL(req.url, 'http://localhost')));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, server, exec, store };
}

function call(port, method, p, body) {
  return fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json() }));
}

function unzip(buf) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err) { reject(err); return; }
      const out = {};
      zipfile.on('entry', (entry) => {
        if (/\/$/.test(entry.fileName)) { zipfile.readEntry(); return; }
        zipfile.openReadStream(entry, (e, stream) => {
          if (e) { reject(e); return; }
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('end', () => { out[entry.fileName] = Buffer.concat(chunks).toString('utf8'); zipfile.readEntry(); });
        });
      });
      zipfile.on('end', () => resolve(out));
      zipfile.on('error', reject);
      zipfile.readEntry();
    });
  });
}

const PROFILE = { name: 'A', type: 'mysql', host: 'h', port: '3306', user: 'u', database: 'd', password: 'p@ss' };

test('profiles：创建/列表掩码/更新/删除', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const created = await call(A.port, 'POST', '/api/navicat/profiles', PROFILE);
  assert.equal(created.status, 200);
  assert.equal(created.body.item.hasPassword, true);
  const id = created.body.item.id;
  const list = await call(A.port, 'GET', '/api/navicat/profiles');
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].secret, undefined);
  const upd = await call(A.port, 'PATCH', '/api/navicat/profiles', { id, name: 'B' });
  assert.equal(upd.body.item.name, 'B');
  const del = await call(A.port, 'DELETE', `/api/navicat/profiles?id=${id}`);
  assert.equal(del.status, 200);
  assert.equal((await call(A.port, 'GET', '/api/navicat/profiles')).body.items.length, 0);
});

test('folders：磁盘节点 kind=disk 创建/列表/删除', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const created = await call(A.port, 'POST', '/api/navicat/folders', { name: '本地磁盘 D:', kind: 'disk' });
  assert.equal(created.status, 200);
  assert.equal(created.body.item.kind, 'disk');
  assert.equal(created.body.item.parentId, '');
  const plain = await call(A.port, 'POST', '/api/navicat/folders', { name: '普通分组' });
  assert.equal(plain.body.item.kind, 'folder');
  const list = await call(A.port, 'GET', '/api/navicat/folders');
  assert.deepEqual(list.body.items.map((f) => [f.name, f.kind]), [['本地磁盘 D:', 'disk'], ['普通分组', 'folder']]);
  const id = created.body.item.id;
  const pid = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  await call(A.port, 'POST', '/api/navicat/move', { id: pid, folderId: id });
  assert.equal((await call(A.port, 'GET', '/api/navicat/profiles')).body.items[0].folderId, id);
  assert.equal((await call(A.port, 'DELETE', `/api/navicat/folders?id=${id}`)).body.ok, true);
  assert.equal((await call(A.port, 'GET', '/api/navicat/profiles')).body.items[0].folderId, '');
});

test('history：记录/列表/删除/重启（新实例读同一文件）仍在', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvhttp-hist-'));
  const file = path.join(dir, 'void.db');
  const A = await start({ history: createNavicatHistory({ file }) });
  t.after(() => A.server.close());
  const pid = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const added = await call(A.port, 'POST', '/api/navicat/history', { sql: 'SELECT 1', profileId: pid, database: 'd' });
  assert.equal(added.status, 200);
  assert.equal(added.body.item.profileName, 'A');
  assert.equal((await call(A.port, 'GET', '/api/navicat/history')).body.items.length, 1);
  const B = await start({ history: createNavicatHistory({ file }) });
  t.after(() => B.server.close());
  const rest = await call(B.port, 'GET', '/api/navicat/history');
  assert.equal(rest.body.items.length, 1);
  assert.equal(rest.body.items[0].sql, 'SELECT 1');
  assert.equal(rest.body.items[0].profileId, pid);
  const hid = rest.body.items[0].id;
  assert.equal((await call(B.port, 'DELETE', `/api/navicat/history?id=${hid}`)).body.ok, true);
  assert.equal((await call(B.port, 'GET', '/api/navicat/history')).body.items.length, 0);
  const C = await start({ history: createNavicatHistory({ file }) });
  t.after(() => C.server.close());
  assert.equal((await call(C.port, 'GET', '/api/navicat/history')).body.items.length, 0);
});

test('folders：创建/列表/重命名/移动连接/删除', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const created = await call(A.port, 'POST', '/api/navicat/folders', { name: '生产' });
  assert.equal(created.status, 200);
  const fid = created.body.item.id;
  assert.equal((await call(A.port, 'POST', '/api/navicat/folders', { name: '生产' })).status, 400);
  const list = await call(A.port, 'GET', '/api/navicat/folders');
  assert.equal(list.body.items.length, 1);
  const renamed = await call(A.port, 'PATCH', '/api/navicat/folders', { id: fid, name: '生产环境' });
  assert.equal(renamed.body.item.name, '生产环境');
  const pid = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const moved = await call(A.port, 'POST', '/api/navicat/move', { id: pid, folderId: fid });
  assert.equal(moved.body.item.folderId, fid);
  const del = await call(A.port, 'DELETE', `/api/navicat/folders?id=${fid}`);
  assert.equal(del.body.ok, true);
  const after = await call(A.port, 'GET', '/api/navicat/profiles');
  assert.equal(after.body.items[0].folderId, '');
});

test('reveal / connstr：明文只在服务端拼装/按需返回', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const rev = await call(A.port, 'POST', '/api/navicat/reveal', { id });
  assert.equal(rev.body.password, 'p@ss');
  const noPw = await call(A.port, 'POST', '/api/navicat/connstr', { id });
  assert.equal(noPw.body.text, 'mysql://u@h:3306/d');
  const withPw = await call(A.port, 'POST', '/api/navicat/connstr', { id, withPassword: true });
  assert.equal(withPw.body.text, 'mysql://u:p%40ss@h:3306/d');
});

test('test：用档案密码测试连接', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const r = await call(A.port, 'POST', '/api/navicat/test', { id });
  assert.equal(r.status, 200);
  assert.equal(A.exec.calls[0].password, 'p@ss');
});

test('exec：写操作先要 confirm，确认后执行', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const need = await call(A.port, 'POST', '/api/navicat/exec', { id, sql: 'INSERT INTO t VALUES (1)' });
  assert.equal(need.body.needConfirm, true);
  assert.equal(need.body.kind, 'write');
  assert.equal(A.exec.calls.length, 0);
  const ok = await call(A.port, 'POST', '/api/navicat/exec', { id, sql: 'INSERT INTO t VALUES (1)', confirm: true });
  assert.equal(ok.body.result.rows.length, 1);
  assert.equal(A.exec.calls.length, 1);
  const read = await call(A.port, 'POST', '/api/navicat/exec', { id, sql: 'SELECT 1' });
  assert.equal(read.body.result.columns[0], 'a');
});

test('ncx：返回 XML，密码为密文', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const r = await call(A.port, 'POST', '/api/navicat/ncx', { ids: [id] });
  assert.match(r.body.xml, /<Connection /);
  assert.doesNotMatch(r.body.xml, /p@ss/);
});

test('错误：404 / 400 bad-type / 未知路径', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  assert.equal((await call(A.port, 'POST', '/api/navicat/reveal', { id: 'nope' })).status, 404);
  assert.equal((await call(A.port, 'POST', '/api/navicat/profiles', { ...PROFILE, type: 'oracle' })).status, 400);
  assert.equal((await call(A.port, 'GET', '/api/navicat/unknown')).status, 404);
});

test('schema：databases/tables 端点', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const dbs = await call(A.port, 'GET', `/api/navicat/schema/databases?id=${id}`);
  assert.equal(dbs.status, 200);
  assert.deepEqual(dbs.body.items, ['db1', 'db2']);
  const tbs = await call(A.port, 'GET', `/api/navicat/schema/tables?id=${id}&database=db2`);
  assert.deepEqual(tbs.body.items, ['t1', 't2']);
  assert.equal(A.exec.calls.find((c) => c.schema === 'tables').db, 'db2');
});

test('exec：database 覆盖档案并传给执行层', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  await call(A.port, 'POST', '/api/navicat/exec', { id, sql: 'SELECT 1', database: 'other' });
  assert.equal(A.exec.calls.find((c) => c.sql === 'SELECT 1').database, 'other');
});

test('pick-file：返回路径 / 取消 / 不支持', async (t) => {
  const A = await start({ pickFile: async () => ({ path: 'C:\\data\\a.db' }) });
  t.after(() => A.server.close());
  const ok = await call(A.port, 'POST', '/api/navicat/pick-file', {});
  assert.equal(ok.status, 200);
  assert.equal(ok.body.path, 'C:\\data\\a.db');

  const B = await start({ pickFile: async () => ({ cancelled: true }) });
  t.after(() => B.server.close());
  const c = await call(B.port, 'POST', '/api/navicat/pick-file', {});
  assert.equal(c.body.cancelled, true);

  const C = await start({ pickFile: async () => ({ error: 'unsupported' }) });
  t.after(() => C.server.close());
  const e = await call(C.port, 'POST', '/api/navicat/pick-file', {});
  assert.equal(e.body.error, 'unsupported');
});

test('export：返回 zip，含导出文件与 errors.txt', async (t) => {
  const A = await start({
    exporter: { build: async () => ({ files: [{ path: 'a.txt', data: 'hi' }], errors: ['warn'] }) },
  });
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const res = await fetch(`http://127.0.0.1:${A.port}/api/navicat/export`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [id], n: 5, formats: ['sql', 'csv'] }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  const files = await unzip(Buffer.from(await res.arrayBuffer()));
  assert.equal(files['a.txt'], 'hi');
  assert.match(files['errors.txt'], /warn/);
});

test('export：无 ids → 400', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/navicat/export', { ids: [] });
  assert.equal(r.status, 400);
});

test('export：databases 覆盖指定库，空串表示全部库', async (t) => {
  let got = null;
  const A = await start({
    exporter: { build: async ({ items }) => { got = items; return { files: [{ path: 'a.txt', data: 'x' }], errors: [] }; } },
  });
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const send = (databases) => fetch(`http://127.0.0.1:${A.port}/api/navicat/export`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [id], n: 5, formats: ['sql'], databases }),
  });
  await send({ [id]: 'picked' });
  assert.equal(got[0].profile.database, 'picked');
  await send({ [id]: '' });
  assert.equal(got[0].profile.database, '');
  await send({});
  assert.equal(got[0].profile.database, 'd');
});

test('export async：后台任务进度与下载', async (t) => {
  const A = await start({
    exporter: {
      build: async ({ onProgress }) => {
        onProgress?.({ dbIndex: 1, dbTotal: 1, tablesDone: 3, tableIndex: 3, tableTotal: 3, db: 'app' });
        return { files: [{ path: 'a.txt', data: 'hi' }], errors: [] };
      },
    },
  });
  t.after(() => A.server.close());
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const started = await call(A.port, 'POST', '/api/navicat/export', { ids: [id], n: 5, formats: ['sql'], async: true });
  const jobId = started.body.jobId;
  assert.ok(jobId);
  let st = null;
  for (let i = 0; i < 50; i += 1) {
    st = await call(A.port, 'GET', `/api/navicat/export/jobs/${jobId}`);
    if (st.body.status === 'done') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(st.body.status, 'done');
  assert.equal(st.body.progress.tablesDone, 3);
  const dl = await fetch(`http://127.0.0.1:${A.port}/api/navicat/export/jobs/${jobId}/download`);
  assert.equal(dl.status, 200);
  const files = await unzip(Buffer.from(await dl.arrayBuffer()));
  assert.equal(files['a.txt'], 'hi');
});

test('export async：指定输出目录时直接写入文件', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'df-exp-'));
  const A = await start({
    exporter: { build: async () => ({ files: [{ path: 'app/schema.sql', data: 'SCHEMA' }], errors: [] }) },
  });
  t.after(() => A.server.close());
  t.after(() => { try { fs.rmSync(out, { recursive: true, force: true }); } catch { /* ignore */ } });
  const id = (await call(A.port, 'POST', '/api/navicat/profiles', PROFILE)).body.item.id;
  const started = await call(A.port, 'POST', '/api/navicat/export', { ids: [id], n: 5, formats: ['sql'], async: true, outDir: out });
  const jobId = started.body.jobId;
  let st = null;
  for (let i = 0; i < 50; i += 1) {
    st = await call(A.port, 'GET', `/api/navicat/export/jobs/${jobId}`);
    if (st.body.status === 'done') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(st.body.status, 'done');
  assert.equal(path.resolve(st.body.outputDir), path.resolve(out));
  assert.equal(fs.readFileSync(path.join(out, 'app', 'schema.sql'), 'utf8'), 'SCHEMA');
});
