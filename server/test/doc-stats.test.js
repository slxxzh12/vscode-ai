import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectDocStats, parseNameStatus } from '../doc-stats.js';
import { makeRepo, commitAs } from './helpers/git-fixture.js';

const RANGE = { since: '2026-09-01', until: '2026-09-10' };

test('parseNameStatus 解析提交与文件状态（含重命名）', () => {
  const out = '@@\x01h1\x01Ann\x01a@x\x012026-09-02T10:00:00\x01c1\nA\ta.md\nM\tb.md\n' +
    '@@\x01h2\x01Bob\x01b@x\x012026-09-03T10:00:00\x01c2\nR100\told.md\tnew.md\n';
  const commits = parseNameStatus(out);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0].files, [{ status: 'added', path: 'a.md' }, { status: 'modified', path: 'b.md' }]);
  assert.deepEqual(commits[1].files, [{ status: 'renamed', path: 'new.md', oldPath: 'old.md' }]);
});

test('collectDocStats 文件类：新增条目、提交数、按作者、区间过滤、.gitkeep 排除', async () => {
  const repo = makeRepo();
  const dir = path.join(repo, 'docs', 'knowledge');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitkeep'), '');
  fs.writeFileSync(path.join(dir, 'a.md'), 'a');
  commitAs(repo, 'add a', '2026-09-02T10:00:00', 'Ann', 'ann@x');
  fs.writeFileSync(path.join(dir, 'b.md'), 'b');
  commitAs(repo, 'add b', '2026-09-03T10:00:00', 'Bob', 'bob@x');
  fs.writeFileSync(path.join(dir, 'a.md'), 'a2');
  commitAs(repo, 'edit a', '2026-09-04T10:00:00', 'Ann', 'ann@x');
  fs.writeFileSync(path.join(dir, 'out.md'), 'o');
  commitAs(repo, 'out', '2026-09-20T10:00:00', 'Ann', 'ann@x');

  const r = await collectDocStats({ ...RANGE, categories: [{ key: 'knowledge', dir }] });
  assert.equal(r.categories[0].ok, true);
  assert.deepEqual(r.entries.map((e) => [e.entry, e.author]).sort(), [['a.md', 'Ann'], ['b.md', 'Bob']]);
  assert.equal(r.commits.length, 3); // out.md 在区间外，不计
  const by = Object.fromEntries(r.entries.map((e) => [e.entry, e]));
  assert.equal(by['a.md'].date.slice(0, 10), '2026-09-02');
  assert.equal(by['b.md'].email, 'bob@x');
});

test('collectDocStats 非 git 目录只标记该类别失败，不影响其它类别', async () => {
  const repo = makeRepo();
  const ok = path.join(repo, 'docs', 'knowledge');
  fs.mkdirSync(ok, { recursive: true });
  fs.writeFileSync(path.join(ok, 'a.md'), 'a');
  commitAs(repo, 'add', '2026-09-02T10:00:00', 'Ann', 'ann@x');
  const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'dfnr-'));
  const r = await collectDocStats({
    ...RANGE,
    categories: [{ key: 'knowledge', dir: ok }, { key: 'rules', dir: notRepo }],
  });
  assert.equal(r.categories[0].ok, true);
  assert.equal(r.categories[1].ok, false);
  assert.equal(r.entries.length, 1);
});

test('collectDocStats 方案类：一层/两层布局归并为 US 条目，作者取首次新增提交', async () => {
  const repo = makeRepo();
  const dir = path.join(repo, 'docs', 'version');
  fs.mkdirSync(path.join(dir, 'US000001-20260901-A'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'US000001-20260901-A', 'README.md'), 'x');
  fs.writeFileSync(path.join(dir, 'US000001-20260901-A', '01.md'), 'x');
  commitAs(repo, 'us1', '2026-09-02T10:00:00', 'Ann', 'ann@x');
  fs.mkdirSync(path.join(dir, 'F0001-特性', 'US000002-20260903-B'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'F0001-特性', 'US000002-20260903-B', 'README.md'), 'x');
  commitAs(repo, 'us2', '2026-09-04T10:00:00', 'Bob', 'bob@x');

  const r = await collectDocStats({ ...RANGE, categories: [{ key: 'solution', dir, kind: 'version' }] });
  assert.deepEqual(r.entries.map((e) => e.entry).sort(), ['F0001-特性/US000002-20260903-B', 'US000001-20260901-A']);
  const us1 = r.entries.find((e) => e.entry === 'US000001-20260901-A');
  assert.equal(us1.isVersion, true);
  assert.equal(us1.author, 'Ann');
  assert.equal(r.commits.length, 2);
});

test('collectDocStats 坏日期/反序抛错', async () => {
  await assert.rejects(
    () => collectDocStats({ since: '2026/09/01', until: '2026-09-10', categories: [] }),
    (e) => e.code === 'bad-date',
  );
  await assert.rejects(
    () => collectDocStats({ since: '2026-09-10', until: '2026-09-01', categories: [] }),
    (e) => e.code === 'bad-range',
  );
});
