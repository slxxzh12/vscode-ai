import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNavicatCrypto } from '../navicat-crypto.js';
import { createNavicatStore, NAVICAT_TYPES } from '../navicat-store.js';

function makeStore(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvstore-'));
  const file = path.join(dir, 'void.db');
  const legacyFile = opts.legacyFile === undefined ? '' : opts.legacyFile;
  return {
    dir,
    file,
    legacyFile,
    store: createNavicatStore({
      file,
      legacyFile,
      crypto: createNavicatCrypto({ keyFile: path.join(dir, '.key') }),
    }),
  };
}

const INPUT = { name: '本地库', type: 'mysql', host: '127.0.0.1', port: '3306', user: 'root', database: 'app', password: 'p@ss' };

test('NAVICAT_TYPES：四类', () => {
  assert.deepEqual([...NAVICAT_TYPES].sort(), ['mysql', 'postgres', 'redis', 'sqlite']);
});

test('create/list：列表不含密码，带 hasPassword', () => {
  const { store } = makeStore();
  const item = store.create(INPUT);
  assert.ok(item.id);
  assert.equal(item.hasPassword, true);
  assert.equal('secret' in item, false);
  assert.equal('password' in item, false);
  const all = store.list();
  assert.equal(all.length, 1);
  assert.equal(all[0].name, '本地库');
  assert.equal(all[0].secret, undefined);
});

test('password：解密取回明文；无密码返回空串', () => {
  const { store } = makeStore();
  const item = store.create(INPUT);
  assert.equal(store.password(item.id), 'p@ss');
  const noPw = store.create({ ...INPUT, name: '无密码', password: '' });
  assert.equal(store.password(noPw.id), '');
});

test('update：改字段；带 password 才改密码', () => {
  const { store } = makeStore();
  const item = store.create(INPUT);
  const upd = store.update(item.id, { name: '改名', port: '3307' });
  assert.equal(upd.name, '改名');
  assert.equal(upd.port, '3307');
  assert.equal(store.password(item.id), 'p@ss');
  store.update(item.id, { password: 'new' });
  assert.equal(store.password(item.id), 'new');
  store.update(item.id, { password: '' });
  assert.equal(store.password(item.id), '');
});

test('bad-type / 空 name / not-found', () => {
  const { store } = makeStore();
  assert.throws(() => store.create({ ...INPUT, type: 'oracle' }), (e) => e.code === 'bad-type');
  assert.throws(() => store.create({ ...INPUT, name: '  ' }), (e) => e.code === 'bad-request');
  assert.throws(() => store.get('nope'), (e) => e.code === 'not-found');
  assert.throws(() => store.update('nope', { name: 'x' }), (e) => e.code === 'not-found');
  assert.equal(store.remove('nope'), false);
});

test('落盘后重新加载仍在（新实例读同一 SQLite）', () => {
  const { dir, file } = makeStore();
  const crypto = createNavicatCrypto({ keyFile: path.join(dir, '.key') });
  const a = createNavicatStore({ file, crypto });
  const item = a.create(INPUT);
  const b = createNavicatStore({ file, crypto });
  assert.equal(b.list().length, 1);
  assert.equal(b.password(item.id), 'p@ss');
});

test('rename / remove', () => {
  const { store } = makeStore();
  const item = store.create(INPUT);
  assert.equal(store.rename(item.id, '新名').name, '新名');
  assert.equal(store.remove(item.id), true);
  assert.equal(store.list().length, 0);
});

test('落盘到 SQLite：库文件存在且不含明文密码', () => {
  const { file, store } = makeStore();
  store.create(INPUT);
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 15).toString('utf8'), 'SQLite format 3');
  const raw = buf.toString('latin1');
  assert.equal(raw.includes('p@ss'), false);
  const text = buf.toString('utf8');
  assert.equal(text.includes('p@ss'), false);
});

test('兼容迁移旧版明文 profiles.json；迁移后新实例直接读 DB', () => {
  const { dir, file } = makeStore();
  const crypto = createNavicatCrypto({ keyFile: path.join(dir, '.key') });
  const legacyFile = path.join(dir, 'profiles.json');
  const oldItem = { id: 'old1', name: '旧库', type: 'mysql', host: 'h', port: '3306', user: 'u', database: 'd', options: {}, secret: crypto.seal('oldpw') };
  const oldFolder = { id: 'gf1', name: '旧分组', parentId: '', kind: 'folder' };
  oldItem.folderId = 'gf1';
  fs.writeFileSync(legacyFile, JSON.stringify({ items: [oldItem], folders: [oldFolder] }), 'utf8');
  const store = createNavicatStore({ file, crypto, legacyFile });
  assert.equal(store.list()[0].name, '旧库');
  assert.equal(store.list()[0].folderId, 'gf1');
  assert.equal(store.password('old1'), 'oldpw');
  assert.equal(store.listFolders()[0].name, '旧分组');
  const again = createNavicatStore({ file, crypto });
  assert.equal(again.list().length, 1);
  assert.equal(again.list()[0].name, '旧库');
});

test('兼容迁移旧版 v2 加密 profiles.json', () => {
  const { dir, file } = makeStore();
  const crypto = createNavicatCrypto({ keyFile: path.join(dir, '.key') });
  const legacyFile = path.join(dir, 'profiles.json');
  const item = { id: 'old2', name: '加密旧库', type: 'sqlite', host: '', port: '', user: '', database: 'x.db', folderId: '', options: {}, secret: crypto.seal('pw2') };
  const enc = crypto.seal2(JSON.stringify({ items: [item], folders: [] }));
  fs.writeFileSync(legacyFile, JSON.stringify({ v: 2, enc }), 'utf8');
  const store = createNavicatStore({ file, crypto, legacyFile });
  assert.equal(store.list()[0].name, '加密旧库');
  assert.equal(store.password('old2'), 'pw2');
});

test('文件夹：创建/重命名/嵌套/删除（连接与子文件夹回到父级）', () => {
  const { store } = makeStore();
  const f1 = store.createFolder({ name: '生产' });
  assert.ok(f1.id);
  assert.equal(f1.parentId, '');
  assert.equal(f1.kind, 'folder');
  const f2 = store.createFolder({ name: '只读', parentId: f1.id });
  assert.equal(f2.parentId, f1.id);
  assert.equal(store.listFolders().length, 2);
  assert.throws(() => store.createFolder({ name: '生产' }), (e) => e.code === 'exists');
  assert.equal(store.renameFolder(f1.id, '生产环境').name, '生产环境');
  const item = store.create({ ...INPUT, folderId: f2.id });
  assert.equal(item.folderId, f2.id);
  assert.equal(store.list()[0].folderId, f2.id);
  const moved = store.move(item.id, f1.id);
  assert.equal(moved.folderId, f1.id);
  assert.equal(store.update(item.id, { name: '改名' }).folderId, f1.id);
  assert.equal(store.removeFolder(f1.id), true);
  const rest = store.listFolders();
  assert.equal(rest.length, 1);
  assert.equal(rest[0].id, f2.id);
  assert.equal(rest[0].parentId, '');
  assert.equal(store.list()[0].folderId, '');
});

test('磁盘节点：kind=disk、强制顶层、默认 folder、落盘恢复', () => {
  const { dir, file } = makeStore();
  const crypto = createNavicatCrypto({ keyFile: path.join(dir, '.key') });
  const a = createNavicatStore({ file, crypto });
  const disk = a.createFolder({ name: '本地磁盘 D:', kind: 'disk', parentId: 'ignored' });
  assert.equal(disk.kind, 'disk');
  assert.equal(disk.parentId, '');
  const folder = a.createFolder({ name: '普通分组' });
  assert.equal(folder.kind, 'folder');
  const b = createNavicatStore({ file, crypto });
  const list = b.listFolders();
  assert.equal(list.find((f) => f.id === disk.id).kind, 'disk');
  assert.equal(list.find((f) => f.id === folder.id).kind, 'folder');
  assert.equal(b.removeFolder(disk.id), true);
  assert.equal(b.listFolders().some((f) => f.id === disk.id), false);
});

test('文件夹：SQLite 落盘后仍可恢复', () => {
  const { dir, file } = makeStore();
  const crypto = createNavicatCrypto({ keyFile: path.join(dir, '.key') });
  const a = createNavicatStore({ file, crypto });
  const f = a.createFolder({ name: '测试组' });
  const item = a.create({ ...INPUT, folderId: f.id });
  const b = createNavicatStore({ file, crypto });
  assert.equal(b.listFolders()[0].name, '测试组');
  assert.equal(b.list()[0].folderId, f.id);
  assert.equal(b.password(item.id), 'p@ss');
});
