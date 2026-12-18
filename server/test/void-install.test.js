import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureVoidWrapper, mergePath, installVoid } from '../void-install.js';

test('ensureVoidWrapper writes Windows void.cmd into share dir with absolute app paths', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-app-'));
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-share-'));
  const r = ensureVoidWrapper({ appDir, platform: 'win32', shareDir });
  assert.equal(r.binDir, path.join(shareDir, 'bin'));
  assert.equal(r.file, path.join(shareDir, 'bin', 'void.cmd'));
  const text = fs.readFileSync(r.file, 'utf8');
  assert.ok(text.includes(path.join(appDir, 'runtime', 'node.exe')));
  assert.ok(text.includes(path.join(appDir, 'server', 'cli', 'void.js')));
  assert.ok(!text.includes('%~dp0'));
});

test('ensureVoidWrapper rewrites target when app dir changes while share path stays stable', () => {
  const appA = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-a-'));
  const appB = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-b-'));
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-share-'));
  const first = ensureVoidWrapper({ appDir: appA, platform: 'win32', shareDir });
  assert.ok(fs.readFileSync(first.file, 'utf8').includes(appA));
  const second = ensureVoidWrapper({ appDir: appB, platform: 'win32', shareDir });
  assert.equal(second.file, first.file);
  const text = fs.readFileSync(second.file, 'utf8');
  assert.ok(text.includes(appB));
  assert.ok(!text.includes(appA));
});

test('ensureVoidWrapper writes POSIX void script into share dir and makes it executable', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-app-'));
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-share-'));
  const r = ensureVoidWrapper({ appDir, platform: 'linux', shareDir });
  assert.equal(r.file, path.join(shareDir, 'bin', 'void'));
  const text = fs.readFileSync(r.file, 'utf8');
  assert.ok(text.includes(appDir.replace(/\\/g, '/')));
  assert.ok(text.includes('server/cli/void.js'));
  if (process.platform !== 'win32') assert.ok((fs.statSync(r.file).mode & 0o111) !== 0);
});

test('mergePath prepends share bin without duplicates (Windows case/slash insensitive)', () => {
  const a = mergePath('C:\\Windows;C:\\Tools', 'D:\\App\\bin', 'win32');
  assert.equal(a.added, true);
  assert.equal(a.path, 'D:\\App\\bin;C:\\Windows;C:\\Tools');
  const b = mergePath('C:\\Windows;d:\\app\\BIN\\', 'D:\\App\\bin', 'win32');
  assert.equal(b.added, false);
});

test('installVoid writes share wrapper and registers PATH once, rewriting target on next install', () => {
  const appA = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-a-'));
  const appB = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-b-'));
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-share-'));
  let current = 'C:\\Windows';
  let writes = 0;
  const readPath = () => current;
  const writePath = (next) => { current = next; writes += 1; };
  const first = installVoid({ appDir: appA, platform: 'win32', shareDir, readPath, writePath });
  assert.equal(first.added, true);
  assert.equal(writes, 1);
  assert.ok(current.startsWith(first.binDir + ';'));
  assert.ok(fs.existsSync(first.file));
  const second = installVoid({ appDir: appB, platform: 'win32', shareDir, readPath, writePath });
  assert.equal(second.added, false);
  assert.equal(writes, 1);
  assert.equal(second.file, first.file);
  const text = fs.readFileSync(second.file, 'utf8');
  assert.ok(text.includes(appB));
  assert.ok(!text.includes(appA));
});

test('installVoid returns unsupported on non-Windows and does not touch PATH', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-'));
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-share-'));
  let writes = 0;
  const r = installVoid({
    appDir,
    platform: 'linux',
    shareDir,
    readPath: () => '/usr/bin',
    writePath: () => { writes += 1; },
  });
  assert.equal(r.unsupported, true);
  assert.equal(writes, 0);
  assert.ok(fs.existsSync(r.file));
});
