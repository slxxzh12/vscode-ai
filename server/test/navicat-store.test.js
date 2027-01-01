import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNavicatCrypto } from '../navicat-crypto.js';
import { createNavicatStore, NAVICAT_TYPES } from '../navicat-store.js';

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvstore-'));
  return {
    dir,
    file: path.join(dir, 'profiles.json'),
    store: createNavicatStore({
      file: path.join(dir, 'profiles.json'),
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

test('落盘后重新加载仍在（新实例读同一文件）', () => {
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

test('落盘为双层加密（v2 + enc），文件中不含明文数据', () => {
  const { file, store } = makeStore();
  store.create(INPUT);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.v, 2);
  assert.ok(raw.enc && raw.enc.box && raw.enc.box.ct);
  assert.equal(raw.items, undefined);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('127.0.0.1'), false);
  assert.equal(text.includes('本地库'), false);
  assert.equal(text.includes('p@ss'), false);
});

test('兼容读取旧版明文 items 并在下次写入升级为双层加密', () => {
  const { dir, file } = makeStore();
  const crypto = createNavicatCrypto({ keyFile: path.join(dir, '.key') });
  const oldItem = { id: 'old1', name: '旧库', type: 'mysql', host: 'h', port: '3306', user: 'u', database: 'd', options: {}, secret: crypto.seal('oldpw') };
  fs.writeFileSync(file, JSON.stringify({ items: [oldItem] }), 'utf8');
  const store = createNavicatStore({ file, crypto });
  assert.equal(store.list()[0].name, '旧库');
  assert.equal(store.password('old1'), 'oldpw');
  store.create({ ...INPUT, name: '新库' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.v, 2);
  const again = createNavicatStore({ file, crypto });
  assert.equal(again.list().length, 2);
});

test('文件夹：创建/重命名/嵌套/删除（连接与子文件夹回到父级）', () => {
  const { store } = makeStore();
  const f1 = store.createFolder({ name: '生产' });
  assert.ok(f1.id);
  assert.equal(f1.parentId, '');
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

test('文件夹：双层加密落盘后仍可恢复', () => {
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
