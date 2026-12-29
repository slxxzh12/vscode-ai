import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createStaticUploadMount, normalizeUploadRelPath } from '../static-upload-mount.js';
import { buildZip } from '../collaboration/zip.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'df-sup-')); }
function listen(mount) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    mount(req, res, url);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
function postForm(port, url, form, headers = {}) {
  return fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers, body: form });
}

test('normalizeUploadRelPath 只允许安全相对路径', () => {
  assert.equal(normalizeUploadRelPath(''), '');
  assert.equal(normalizeUploadRelPath('/a\\b/'), 'a/b');
  assert.equal(normalizeUploadRelPath('目录/子目录'), '目录/子目录');
  assert.throws(() => normalizeUploadRelPath('../x'));
  assert.throws(() => normalizeUploadRelPath('a/../../x'));
  assert.throws(() => normalizeUploadRelPath('C:/x'));
  assert.throws(() => normalizeUploadRelPath('a/b:c'));
});

test('静态上传：JWT 鉴权、指定目录解压并记录上传历史', async (t) => {
  const dir = tmpDir();
  const staticDir = path.join(dir, 'static');
  fs.mkdirSync(staticDir, { recursive: true });
  const recordsFile = path.join(dir, 'records.json');
  const auth = {
    verify(token) {
      return token === 'good-token' ? { employeeId: 'E1001', username: 'alice', name: 'Alice' } : null;
    },
  };
  const store = {
    list: () => [{ id: 'site1', name: '站点1', staticDir, sitePrefix: '/site1', enabled: true }],
  };
  const mount = createStaticUploadMount({ auth, store, recordsFile, defaultStaticDir: staticDir });
  const server = await listen(mount);
  t.after(() => server.close());
  const port = server.address().port;

  const zip = buildZip([
    { name: 'index.html', data: '<h1>ok</h1>' },
    { name: 'sub/app.js', data: 'console.log(1)' },
  ]);

  const noToken = new FormData();
  noToken.append('file', new Blob([zip], { type: 'application/zip' }), 'web.zip');
  assert.equal((await postForm(port, '/api/static-upload', noToken)).status, 403);

  const badToken = new FormData();
  badToken.append('file', new Blob([zip], { type: 'application/zip' }), 'web.zip');
  assert.equal((await postForm(port, '/api/static-upload?token=bad', badToken)).status, 403);

  const badPath = new FormData();
  badPath.append('file', new Blob([zip], { type: 'application/zip' }), 'web.zip');
  badPath.append('path', '../escape');
  const badPathRes = await postForm(port, '/api/static-upload', badPath, { Authorization: 'Bearer good-token' });
  assert.equal(badPathRes.status, 400);

  const form = new FormData();
  form.append('file', new Blob([zip], { type: 'application/zip' }), 'web.zip');
  form.append('path', '/demo/site');
  form.append('site', 'site1');
  const res = await postForm(port, '/api/static-upload', form, { 'X-DF-Token': 'good-token' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.record.path, 'demo/site');
  assert.equal(body.record.sitePrefix, '/site1');
  assert.equal(body.record.fileName, 'web.zip');
  assert.equal(body.record.files, 2);
  assert.equal(body.record.employeeId, 'E1001');
  assert.equal(fs.readFileSync(path.join(staticDir, 'demo/site/index.html'), 'utf8'), '<h1>ok</h1>');
  assert.equal(fs.readFileSync(path.join(staticDir, 'demo/site/sub/app.js'), 'utf8'), 'console.log(1)');

  const listRes = await fetch(`http://127.0.0.1:${port}/api/static-upload/records`);
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].fileName, 'web.zip');

  const saved = JSON.parse(fs.readFileSync(recordsFile, 'utf8'));
  assert.equal(saved.items.length, 1);
});
