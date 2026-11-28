import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { sanitizeReportName, resolveStaticTarget, writeReport, createReportMount } from '../report-mount.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'df-report-')); }

function fakeStore(map) {
  return {
    get(id) {
      if (map[id]) return map[id];
      throw Object.assign(new Error('not-found'), { code: 'not-found' });
    },
  };
}

function callMount(mount, { method = 'POST', pathname = '/api/report/static', body = {} } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = pathname;
  const out = { status: 0, headers: null, body: '' };
  return new Promise((resolve) => {
    const res = {
      writeHead(status, headers) { out.status = status; out.headers = headers || null; },
      end(chunk) { out.body = chunk ? String(chunk) : ''; resolve(out); },
    };
    mount(req, res, new URL(`http://localhost${pathname}`));
  });
}

test('sanitizeReportName：只接受安全字符且必须 .md，去掉路径段', () => {
  assert.equal(sanitizeReportName('docstat-report.md'), 'docstat-report.md');
  assert.equal(sanitizeReportName('a/b/c.md'), 'c.md');
  assert.equal(sanitizeReportName('..\\..\\x.md'), 'x.md');
  assert.equal(sanitizeReportName('../../etc/passwd.md'), 'passwd.md');
  assert.equal(sanitizeReportName('bad name.md'), '');
  assert.equal(sanitizeReportName('noext'), '');
  assert.equal(sanitizeReportName('a.txt'), '');
  assert.equal(sanitizeReportName(''), '');
  assert.equal(sanitizeReportName('.hidden.md'), '');
});

test('resolveStaticTarget：存在且有 staticDir 才返回，否则 null', () => {
  const store = fakeStore({ s1: { id: 's1', staticDir: 'C:/x' }, s2: { id: 's2', staticDir: '' } });
  assert.equal(resolveStaticTarget(store, 's1').id, 's1');
  assert.equal(resolveStaticTarget(store, 's2'), null);
  assert.equal(resolveStaticTarget(store, 'nope'), null);
  assert.equal(resolveStaticTarget(store, ''), null);
  assert.equal(resolveStaticTarget(null, 's1'), null);
});

test('writeReport：写入目录内文件，拒绝穿越', () => {
  const dir = tmpDir();
  const full = writeReport(dir, 'r.md', '# hi\n');
  assert.equal(fs.readFileSync(full, 'utf8'), '# hi\n');
  assert.throws(() => writeReport(dir, '../escape.md', 'x'), /bad-path/);
});

test('POST /api/report/static：写入成功返回 ok + name', async () => {
  const dir = tmpDir();
  const mount = createReportMount({ store: fakeStore({ s1: { id: 's1', staticDir: dir } }) });
  const out = await callMount(mount, { body: { siteId: 's1', fileName: 'token-report.md', content: '# Token\n' } });
  assert.equal(out.status, 200);
  const j = JSON.parse(out.body);
  assert.equal(j.ok, true);
  assert.equal(j.name, 'token-report.md');
  assert.equal(fs.readFileSync(path.join(dir, 'token-report.md'), 'utf8'), '# Token\n');
});

test('POST /api/report/static：非法文件名 / 空内容 / 无静态网站 分别 400/400/404', async () => {
  const dir = tmpDir();
  const mount = createReportMount({ store: fakeStore({ s1: { id: 's1', staticDir: dir } }) });
  const badName = await callMount(mount, { body: { siteId: 's1', fileName: 'a.txt', content: 'x' } });
  assert.equal(badName.status, 400);
  assert.equal(JSON.parse(badName.body).error, 'bad-name');

  const empty = await callMount(mount, { body: { siteId: 's1', fileName: 'a.md', content: '   ' } });
  assert.equal(empty.status, 400);
  assert.equal(JSON.parse(empty.body).error, 'empty-content');

  const noSite = await callMount(mount, { body: { siteId: 'zzz', fileName: 'a.md', content: 'x' } });
  assert.equal(noSite.status, 404);
  assert.equal(JSON.parse(noSite.body).error, 'no-static-site');
});

test('未知路径返回 404', async () => {
  const mount = createReportMount({ store: fakeStore({}) });
  const out = await callMount(mount, { pathname: '/api/report/nope', body: {} });
  assert.equal(out.status, 404);
});
