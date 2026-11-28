# 方案统计（文档贡献统计）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在统计页新增「方案统计」顶层页签，按 git 提交时间统计版本方案/规则/知识/经验/流程/技能等文档的新增条目数、提交数，并按 git 作者汇总贡献，提供概览、按人、明细、趋势四视图。

**Architecture:** 后端新增只读模块 `server/doc-stats.js`，对「代码生成流水线」已配置的文档槽位目录逐个跑 `git log --relative --name-status`，产出结构化的 categories/entries/commits；新增 `POST /api/doc-stats` 路由。前端新增纯函数 `web/src/docStat.ts`（聚合/分桶）与页面 `web/src/components/DocStat.vue`，挂到 `CodeStats.vue` 的新顶层页签。不新增数据表、不落库。

**Tech Stack:** Node ESM、`node:child_process`（经 `server/git-log.js` 的 `runGitRaw`）、`node --test`；Vue 3 + TypeScript + Vitest（`web/src` 同目录 `*.test.ts`）。

**Spec:** `docs/superpowers/specs/2026-11-28-doc-contribution-statistics-design.md`

---

## File Structure

- Create `server/doc-stats.js` — 纯统计模块：解析 git name-status、按类别目录汇总提交与新增条目（含 US 方案归并），抛出 `bad-date`/`bad-range`，单目录失败隔离。
- Create `server/test/doc-stats.test.js` — 真实临时 git 仓库测试。
- Modify `server/pipeline/us-detect.js` — 导出复用 `usRefOfPath`。
- Modify `server/test/us-detect-state.test.js` — 覆盖 `usRefOfPath`。
- Modify `server/test/helpers/git-fixture.js` — 增加 `commitAs`（指定作者）。
- Modify `server/http-api.js` — 引入 `collectDocStats` / `DOC_SLOTS`，新增 `POST /api/doc-stats`。
- Modify `server/test/http-api.test.js` — 路由测试。
- Create `web/src/docStat.ts` — 前端类型与纯函数（summarize/aggregateByAuthor/bucketKey/bucketTrend/fetchDocStats）。
- Create `web/src/docStat.test.ts` — 纯函数单测。
- Create `web/src/components/DocStat.vue` — 页签内容。
- Create `web/src/components/DocStat.test.ts` — 组件渲染测试。
- Modify `web/src/components/CodeStats.vue` — 新增 `docstats` 顶层页签。
- Modify `web/src/App.vue` — `StatTab` 类型与 hash 路由支持 `docstats`。
- Modify `shared/i18n/zh-CN.js` / `shared/i18n/en.js` — 新增 `docstat.*` 词条与 `codestat.tab.docstats`。

---

## Task 1: 导出 `usRefOfPath`

**Files:**
- Modify: `server/pipeline/us-detect.js`
- Test: `server/test/us-detect-state.test.js`

- [ ] **Step 1: 写失败测试**

在 `server/test/us-detect-state.test.js` 顶部把导入改为：

```js
import { US_RE, listUsDirs, usRefOfPath } from '../pipeline/us-detect.js';
```

在文件末尾追加：

```js
test('usRefOfPath：一层/两层 US 路径解析为方案引用', () => {
  assert.equal(usRefOfPath('US000001-2021-A/README.md'), 'US000001-2021-A');
  assert.equal(usRefOfPath('F0001-用户管理/US000003-2023-C/01.md'), 'F0001-用户管理/US000003-2023-C');
  assert.equal(usRefOfPath('F0001-用户管理/README.md'), '');
  assert.equal(usRefOfPath('docs/version/US000001-x/a.md'), '');
  assert.equal(usRefOfPath(''), '');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/us-detect-state.test.js"`
Expected: FAIL — `usRefOfPath is not a function`

- [ ] **Step 3: 实现并导出**

在 `server/pipeline/us-detect.js` 末尾追加：

```js
// 从相对路径解析方案引用：`US.../` 或 `F0001-特性/US.../`；非方案路径返回空串。
export function usRefOfPath(rel) {
  const segs = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!segs.length) return '';
  if (US_RE.test(segs[0])) return segs[0];
  if (FEATURE_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) return `${segs[0]}/${segs[1]}`;
  return '';
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/us-detect-state.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```powershell
git add server/pipeline/us-detect.js server/test/us-detect-state.test.js
git commit -m "feat(docstats): 导出 usRefOfPath 复用于文档贡献统计"
```

---

## Task 2: `doc-stats.js` 核心（解析 + 文件类 + 校验 + 隔离）

**Files:**
- Create: `server/doc-stats.js`
- Create: `server/test/doc-stats.test.js`
- Modify: `server/test/helpers/git-fixture.js`

- [ ] **Step 1: 增加测试夹具 `commitAs`**

在 `server/test/helpers/git-fixture.js` 末尾追加：

```js
// 以指定作者/时间提交（用于按人归属测试）。
export function commitAs(repo, msg, iso, name, email) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso,
  };
  execFileSync('git', ['-C', repo, 'add', '-A'], { env, windowsHide: true });
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', msg], { env, windowsHide: true });
}
```

- [ ] **Step 2: 写失败测试**

创建 `server/test/doc-stats.test.js`：

```js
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
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node --test "server/test/doc-stats.test.js"`
Expected: FAIL — 找不到 `../doc-stats.js`

- [ ] **Step 4: 实现 `server/doc-stats.js`**

```js
import { runGitRaw } from './git-log.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_MAP = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'modified', T: 'modified' };
const SKIP_NAMES = new Set(['.gitkeep', '.devflow-monitor.json']);
const MAX_COMMITS = 2000;

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

// 解析 `git log --name-status --pretty=format:@@%x01...` 输出。
export function parseNameStatus(out) {
  const commits = [];
  let cur = null;
  for (const line of String(out || '').split('\n')) {
    if (!line) continue;
    if (line.startsWith('@@')) {
      const p = line.split('\x01');
      const hash = p[1] || '';
      cur = {
        hash, short: hash.slice(0, 7), author: p[2] || '', email: p[3] || '',
        date: p[4] || '', subject: p.slice(5).join('\x01'), files: [],
      };
      commits.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = line.match(/^([AMDRTC])\d*\t(.*)$/);
    if (!m) continue;
    const status = STATUS_MAP[m[1]];
    const rest = m[2];
    let path = rest;
    let oldPath = null;
    if ((m[1] === 'R' || m[1] === 'C') && rest.includes('\t')) {
      const i = rest.indexOf('\t');
      oldPath = rest.slice(0, i);
      path = rest.slice(i + 1);
    }
    cur.files.push({ status, path, ...(oldPath ? { oldPath } : {}) });
  }
  return commits;
}

function baseName(p) {
  const s = String(p || '').split(/[\\/]/);
  return s[s.length - 1] || '';
}

async function collectCategory({ key, dir, since, until, runGit }) {
  const out = await runGit([
    '-C', dir, '-c', 'core.quotepath=false', 'log',
    `--since=${since}T00:00:00`, `--until=${until}T23:59:59`, '--no-merges', '-M', '--relative',
    '--name-status', '--pretty=format:@@%x01%H%x01%an%x01%ae%x01%aI%x01%s', '--', '.',
  ], { timeout: 30000 });
  const parsed = parseNameStatus(out);
  const commits = parsed.slice(0, MAX_COMMITS).map((c) => ({
    category: key, hash: c.hash, short: c.short, author: c.author, email: c.email, date: c.date, subject: c.subject,
    files: c.files.map((f) => ({ path: f.path, status: f.status })),
  }));
  const entries = [];
  const seen = new Set();
  // git 默认新→旧，反转成时间正序，取条目「首次新增」提交的作者/时间。
  for (const c of [...commits].reverse()) {
    for (const f of c.files) {
      if (f.status !== 'added') continue;
      if (SKIP_NAMES.has(baseName(f.path))) continue;
      const entry = f.path;
      if (seen.has(entry)) continue;
      seen.add(entry);
      entries.push({ category: key, entry, isVersion: false, date: c.date, author: c.author, email: c.email });
    }
  }
  return { entries, commits, truncated: parsed.length > MAX_COMMITS };
}

export async function collectDocStats({ since, until, categories, runGit = runGitRaw } = {}) {
  if (!DATE_RE.test(since || '') || !DATE_RE.test(until || '')) throw err('bad-date');
  if (since > until) throw err('bad-range');
  const list = Array.isArray(categories) ? categories : [];
  const cats = [];
  const entries = [];
  const commits = [];
  for (const c of list) {
    const key = String((c && c.key) || '');
    const dir = String((c && c.dir) || '').trim();
    if (!key || !dir) continue;
    try {
      const r = await collectCategory({ key, dir, since, until, runGit });
      cats.push({ key, dir, ok: true, ...(r.truncated ? { truncated: true } : {}) });
      entries.push(...r.entries);
      commits.push(...r.commits);
    } catch (e) {
      cats.push({ key, dir, ok: false, error: (e && e.code) || (e && e.message) || 'failed' });
    }
  }
  return { range: { since, until }, categories: cats, entries, commits };
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test "server/test/doc-stats.test.js"`
Expected: PASS（4 个测试）

- [ ] **Step 6: 提交**

```powershell
git add server/doc-stats.js server/test/doc-stats.test.js server/test/helpers/git-fixture.js
git commit -m "feat(docstats): 文档贡献统计后端模块（提交/新增条目/区间/隔离）"
```

---

## Task 3: 方案类（US 文件夹）归并

**Files:**
- Modify: `server/doc-stats.js`
- Test: `server/test/doc-stats.test.js`

- [ ] **Step 1: 写失败测试**

在 `server/test/doc-stats.test.js` 追加：

```js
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/doc-stats.test.js"`
Expected: FAIL — 方案路径被当普通文件，条目为 `US000001-.../README.md` 等

- [ ] **Step 3: 实现方案归并**

在 `server/doc-stats.js` 顶部导入：

```js
import { usRefOfPath } from './pipeline/us-detect.js';
```

把 `collectCategory` 的签名改为接收 `kind`，并在新增条目循环里处理方案类。将 `collectCategory` 中这段：

```js
async function collectCategory({ key, dir, since, until, runGit }) {
```

改为：

```js
async function collectCategory({ key, dir, kind, since, until, runGit }) {
```

把新增条目循环里：

```js
      if (SKIP_NAMES.has(baseName(f.path))) continue;
      const entry = f.path;
      if (seen.has(entry)) continue;
      seen.add(entry);
      entries.push({ category: key, entry, isVersion: false, date: c.date, author: c.author, email: c.email });
```

改为：

```js
      if (SKIP_NAMES.has(baseName(f.path))) continue;
      let entry = f.path;
      let isVersion = false;
      if (kind === 'version') {
        const ref = usRefOfPath(f.path);
        if (!ref) continue;
        entry = ref;
        isVersion = true;
      }
      if (seen.has(entry)) continue;
      seen.add(entry);
      entries.push({ category: key, entry, isVersion, date: c.date, author: c.author, email: c.email });
```

在 `collectDocStats` 的循环里，把：

```js
    try {
      const r = await collectCategory({ key, dir, since, until, runGit });
```

改为：

```js
    const kind = (c && c.kind) === 'version' ? 'version' : 'files';
    try {
      const r = await collectCategory({ key, dir, kind, since, until, runGit });
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/doc-stats.test.js"`
Expected: PASS（5 个测试）

- [ ] **Step 5: 提交**

```powershell
git add server/doc-stats.js server/test/doc-stats.test.js
git commit -m "feat(docstats): 方案类按 US 文件夹归并新增条目"
```

---

## Task 4: HTTP 路由 `POST /api/doc-stats`

**Files:**
- Modify: `server/http-api.js`
- Test: `server/test/http-api.test.js`

- [ ] **Step 1: 写失败测试**

在 `server/test/http-api.test.js` 末尾追加：

```js
test('/api/doc-stats 按流水线已配置目录统计', async (t) => {
  const root = tmpDir();
  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'tester']);
  git(root, ['config', 'user.email', 't@t']);
  const kb = path.join(root, 'docs', 'knowledge');
  fs.mkdirSync(kb, { recursive: true });
  fs.writeFileSync(path.join(kb, 'a.md'), 'a');
  commit(root, 'add a', '2026-09-02T10:00:00');
  const store = createDocUpdateStore({ file: path.join(root, 'doc-update.json') });
  store.write({ knowledge: { path: kb, selected: true } });
  const server = await start(new Projects({ projects: [{ id: 'p', name: 'P', root }] }), { docUpdateStore: store });
  t.after(() => server.close());

  const res = await post(server, '/api/doc-stats', { since: '2026-09-01', until: '2026-09-10' });
  assert.equal(res.status, 200);
  const j = JSON.parse(res.body);
  assert.equal(j.categories.length, 1);
  assert.equal(j.categories[0].key, 'knowledge');
  assert.ok(j.entries.some((e) => e.entry === 'a.md'));
});

test('/api/doc-stats 无配置目录返回空 categories', async (t) => {
  const root = tmpDir();
  const store = createDocUpdateStore({ file: path.join(root, 'doc-update.json') });
  const server = await start(new Projects({ projects: [{ id: 'p', name: 'P', root }] }), { docUpdateStore: store });
  t.after(() => server.close());
  const res = await post(server, '/api/doc-stats', { since: '2026-09-01', until: '2026-09-10' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).categories, []);
});

test('/api/doc-stats 坏日期 400', async (t) => {
  const root = tmpDir();
  const store = createDocUpdateStore({ file: path.join(root, 'doc-update.json') });
  const server = await start(new Projects({ projects: [{ id: 'p', name: 'P', root }] }), { docUpdateStore: store });
  t.after(() => server.close());
  const res = await post(server, '/api/doc-stats', { since: '2026/09/01', until: '2026-09-10' });
  assert.equal(res.status, 400);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/http-api.test.js"`
Expected: FAIL — 路由返回 404 `{ error: 'not found' }`

- [ ] **Step 3: 实现路由**

在 `server/http-api.js` 顶部导入区（`import { collectGitChanges, runGitRaw } from './git-log.js';` 之后）加入：

```js
import { collectDocStats } from './doc-stats.js';
import { DOC_SLOTS } from './doc-update-store.js';
```

在 `/api/doc-update/init-samples` 路由块之后（即 `}` 结束该块、下一行是 `/api/composer/prefs` 之前）插入：

```js
      if (url.pathname === '/api/doc-stats' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const state = docUpdateStore ? docUpdateStore.read() : {};
        const categories = [];
        for (const slot of DOC_SLOTS) {
          if (slot === 'code') continue;
          const dir = String(state?.[slot]?.path || '').trim();
          if (!state?.[slot]?.selected || !dir) continue;
          categories.push({ key: slot, dir, kind: slot === 'solution' ? 'version' : 'files' });
        }
        sendJson(res, 200, await collectDocStats({ since: body.since, until: body.until, categories }));
        return;
      }
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/http-api.test.js"`
Expected: PASS（新增 3 个测试通过）

- [ ] **Step 5: 提交**

```powershell
git add server/http-api.js server/test/http-api.test.js
git commit -m "feat(docstats): 新增 POST /api/doc-stats 路由"
```

---

## Task 5: 前端纯函数 `docStat.ts`

**Files:**
- Create: `web/src/docStat.ts`
- Create: `web/src/docStat.test.ts`

- [ ] **Step 1: 写失败测试**

创建 `web/src/docStat.test.ts`：

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  summarize, aggregateByAuthor, bucketKey, bucketTrend, fetchDocStats,
  type DocStatEntry, type DocStatCommit, type DocStatCategory,
} from './docStat';

const e = (category: string, entry: string, author: string, email: string, date: string): DocStatEntry =>
  ({ category, entry, isVersion: false, author, email, date });
const c = (category: string, author: string, email: string, date: string): DocStatCommit =>
  ({ category, hash: author + date, short: author, author, email, date, subject: '', files: [] });
const cat = (key: string): DocStatCategory => ({ key, dir: '/d', ok: true });

describe('summarize', () => {
  it('按类别统计新增条目/提交，含配置但为 0 的类别', () => {
    const s = summarize(
      [e('knowledge', 'a.md', 'Ann', 'a@x', '2026-09-02'), e('solution', 'US1', 'Bob', 'b@x', '2026-09-03')],
      [c('knowledge', 'Ann', 'a@x', '2026-09-02')],
      [cat('knowledge'), cat('solution'), cat('rules')],
    );
    expect(s.totalEntries).toBe(2);
    expect(s.totalCommits).toBe(1);
    expect(s.byCategory.knowledge).toEqual({ entries: 1, commits: 1 });
    expect(s.byCategory.solution).toEqual({ entries: 1, commits: 0 });
    expect(s.byCategory.rules).toEqual({ entries: 0, commits: 0 });
  });
});

describe('aggregateByAuthor', () => {
  it('按邮箱合并，累计条目/提交并按类别拆分，按提交数降序', () => {
    const rows = aggregateByAuthor(
      [e('knowledge', 'a.md', 'Ann', 'a@x', '2026-09-02'), e('solution', 'US1', 'Ann', 'a@x', '2026-09-03'), e('rules', 'r.md', 'Bob', 'b@x', '2026-09-04')],
      [c('knowledge', 'Ann', 'a@x', '2026-09-02'), c('rules', 'Bob', 'b@x', '2026-09-04'), c('solution', 'Bob', 'b@x', '2026-09-05')],
    );
    expect(rows[0].author).toBe('Bob');
    expect(rows[0].commits).toBe(2);
    expect(rows[0].entries).toBe(1);
    expect(rows[0].byCategory.rules).toEqual({ entries: 1, commits: 1 });
    const ann = rows.find((r) => r.author === 'Ann')!;
    expect(ann.entries).toBe(2);
    expect(ann.commits).toBe(1);
    expect(ann.byCategory.solution).toEqual({ entries: 1, commits: 0 });
  });
});

describe('bucketKey', () => {
  it('日/周/月分桶', () => {
    expect(bucketKey('2026-09-02T10:00:00', 'day')).toBe('2026-09-02');
    expect(bucketKey('2026-09-02T10:00:00', 'week')).toBe('2026-08-31'); // 周三 → 周一
    expect(bucketKey('2026-09-30T10:00:00', 'month')).toBe('2026-09');
  });
});

describe('bucketTrend', () => {
  it('分桶升序、series 与桶对齐、保留空类别', () => {
    const t = bucketTrend(
      [
        { date: '2026-09-02T10:00:00', category: 'knowledge' },
        { date: '2026-09-09T10:00:00', category: 'knowledge' },
        { date: '2026-09-02T10:00:00', category: 'rules' },
      ],
      'week',
      ['knowledge', 'rules', 'solution'],
    );
    expect(t.buckets).toEqual(['2026-08-31', '2026-09-07']);
    const k = t.series.find((s) => s.key === 'knowledge')!;
    const r = t.series.find((s) => s.key === 'rules')!;
    const s = t.series.find((s) => s.key === 'solution')!;
    expect(k.values).toEqual([1, 1]);
    expect(r.values).toEqual([1, 0]);
    expect(s.values).toEqual([0, 0]);
  });
});

describe('fetchDocStats', () => {
  afterEach(() => vi.unstubAllGlobals());
  const params = { since: '2026-09-01', until: '2026-09-10' };

  it('POST /api/doc-stats 成功返回', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ categories: [], entries: [], commits: [] }) };
    }));
    await fetchDocStats(params);
    expect(calls[0].url).toBe('/api/doc-stats');
    expect(calls[0].init.method).toBe('POST');
  });

  it('失败：拼 error 与 message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'bad date' }) })));
    await expect(fetchDocStats(params)).rejects.toThrow('bad date');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm.cmd --prefix web run test -- docStat`
Expected: FAIL — 找不到 `./docStat`

- [ ] **Step 3: 实现 `web/src/docStat.ts`**

```ts
import { defaultRange } from './gitStat';

export type DocStatGranularity = 'day' | 'week' | 'month';
export type DocStatMetric = 'entries' | 'commits';

export interface DocStatCategory { key: string; dir: string; ok: boolean; error?: string; truncated?: boolean }
export interface DocStatEntry { category: string; entry: string; isVersion: boolean; date: string; author: string; email: string }
export interface DocStatCommit {
  category: string; hash: string; short: string; author: string; email: string; date: string; subject: string;
  files: { path: string; status: string }[];
}
export interface DocStatsResult {
  range: { since: string; until: string };
  categories: DocStatCategory[];
  entries: DocStatEntry[];
  commits: DocStatCommit[];
}

export interface DocCategoryCount { entries: number; commits: number }
export interface DocSummary { totalEntries: number; totalCommits: number; byCategory: Record<string, DocCategoryCount> }
export interface DocAuthorRow {
  author: string; email: string; entries: number; commits: number;
  byCategory: Record<string, DocCategoryCount>;
}
export interface TrendSeries { key: string; values: number[] }
export interface Trend { buckets: string[]; series: TrendSeries[] }

export const defaultDocRange = defaultRange;

function authorKey(x: { author: string; email: string }): string { return x.email || x.author || ''; }

function ensureCount(map: Record<string, DocCategoryCount>, cat: string): DocCategoryCount {
  let c = map[cat];
  if (!c) { c = { entries: 0, commits: 0 }; map[cat] = c; }
  return c;
}

export function summarize(entries: DocStatEntry[], commits: DocStatCommit[], categories: DocStatCategory[]): DocSummary {
  const byCategory: Record<string, DocCategoryCount> = {};
  for (const c of categories) byCategory[c.key] = { entries: 0, commits: 0 };
  for (const e of entries) ensureCount(byCategory, e.category).entries += 1;
  for (const c of commits) ensureCount(byCategory, c.category).commits += 1;
  return { totalEntries: entries.length, totalCommits: commits.length, byCategory };
}

export function aggregateByAuthor(entries: DocStatEntry[], commits: DocStatCommit[]): DocAuthorRow[] {
  const map = new Map<string, DocAuthorRow>();
  function rowOf(x: { author: string; email: string }): DocAuthorRow {
    const k = authorKey(x);
    let r = map.get(k);
    if (!r) { r = { author: x.author, email: x.email, entries: 0, commits: 0, byCategory: {} }; map.set(k, r); }
    if (!r.author && x.author) r.author = x.author;
    if (!r.email && x.email) r.email = x.email;
    return r;
  }
  for (const e of entries) {
    const r = rowOf(e);
    r.entries += 1;
    ensureCount(r.byCategory, e.category).entries += 1;
  }
  for (const c of commits) {
    const r = rowOf(c);
    r.commits += 1;
    ensureCount(r.byCategory, c.category).commits += 1;
  }
  return [...map.values()].sort((a, b) =>
    b.commits - a.commits || b.entries - a.entries || a.author.localeCompare(b.author));
}

function pad(n: number): string { return String(n).padStart(2, '0'); }
function ymd(d: Date): string { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

export function bucketKey(date: string, g: DocStatGranularity): string {
  const y = parseInt(date.slice(0, 4), 10) || 1970;
  const m = parseInt(date.slice(5, 7), 10) || 1;
  const d = parseInt(date.slice(8, 10), 10) || 1;
  const dt = new Date(y, m - 1, d);
  if (g === 'month') return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
  if (g === 'week') {
    const off = (dt.getDay() + 6) % 7; // 周一为一周起点
    dt.setDate(dt.getDate() - off);
    return ymd(dt);
  }
  return ymd(dt);
}

export function bucketTrend(
  items: { date: string; category: string }[],
  g: DocStatGranularity,
  categoryOrder: string[] = [],
): Trend {
  const grid = new Map<string, Map<string, number>>();
  const catSet = new Set<string>(categoryOrder);
  for (const it of items) {
    const b = bucketKey(it.date, g);
    let m = grid.get(b);
    if (!m) { m = new Map(); grid.set(b, m); }
    m.set(it.category, (m.get(it.category) || 0) + 1);
    catSet.add(it.category);
  }
  const buckets = [...grid.keys()].sort();
  const series = [...catSet].map((cat) => ({
    key: cat,
    values: buckets.map((b) => grid.get(b)?.get(cat) || 0),
  }));
  return { buckets, series };
}

export async function fetchDocStats(params: { since: string; until: string }): Promise<DocStatsResult> {
  const res = await fetch('/api/doc-stats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = (j.error || msg) + (j.message ? `：${j.message}` : '');
    } catch { /* keep status */ }
    throw new Error(msg);
  }
  return res.json() as Promise<DocStatsResult>;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm.cmd --prefix web run test -- docStat`
Expected: PASS

- [ ] **Step 5: 提交**

```powershell
git add web/src/docStat.ts web/src/docStat.test.ts
git commit -m "feat(docstats): 前端贡献统计纯函数与单测"
```

---

## Task 6: i18n 词条（中英同步）

**Files:**
- Modify: `shared/i18n/zh-CN.js`
- Modify: `shared/i18n/en.js`

- [ ] **Step 1: 写中文词条**

在 `shared/i18n/zh-CN.js` 的 `'codestat.tab.docs': '代码生成流水线',` 下一行追加：

```js
  'codestat.tab.docstats': '方案统计',
  'docstat.need_config': '请先在「代码生成流水线」配置并勾选文档目录（方案/规则/知识/经验/流程/技能）。',
  'docstat.summary': '概览',
  'docstat.stat.entries': '新增条目',
  'docstat.stat.commits': '提交数',
  'docstat.total': '合计',
  'docstat.by_author': '按人贡献',
  'docstat.details': '新增明细',
  'docstat.trend': '趋势',
  'docstat.trend.metric': '指标',
  'docstat.trend.entries': '新增条目',
  'docstat.trend.commits': '提交数',
  'docstat.gran.day': '日',
  'docstat.gran.week': '周',
  'docstat.gran.month': '月',
  'docstat.filter.all': '全部',
  'docstat.col.category': '类别',
  'docstat.col.author': '作者',
  'docstat.col.email': '邮箱',
  'docstat.col.entries': '新增条目',
  'docstat.col.commits': '提交数',
  'docstat.col.entry': '条目',
  'docstat.col.date': '日期',
  'docstat.col.dir': '目录',
  'docstat.empty': '该区间没有新增文档。',
  'docstat.dir_failed': '目录无法统计（可能不是 git 仓库）：{dir}',
  'docstat.truncated': '结果已截断',
  'docstat.cat.solution': '方案',
  'docstat.cat.rules': '规则',
  'docstat.cat.knowledge': '知识',
  'docstat.cat.experience': '经验',
  'docstat.cat.workflow': '流程',
  'docstat.cat.skills': '技能',
```

- [ ] **Step 2: 写英文词条（键集合必须一致）**

在 `shared/i18n/en.js` 的 `'codestat.tab.docs': 'Code Generation Pipeline',` 下一行追加：

```js
  'codestat.tab.docstats': 'Doc Contribution',
  'docstat.need_config': 'Configure doc directories first in "Code Generation Pipeline" (solution/rules/knowledge/experience/workflow/skills).',
  'docstat.summary': 'Overview',
  'docstat.stat.entries': 'New entries',
  'docstat.stat.commits': 'Commits',
  'docstat.total': 'Total',
  'docstat.by_author': 'By author',
  'docstat.details': 'New entries',
  'docstat.trend': 'Trend',
  'docstat.trend.metric': 'Metric',
  'docstat.trend.entries': 'New entries',
  'docstat.trend.commits': 'Commits',
  'docstat.gran.day': 'Day',
  'docstat.gran.week': 'Week',
  'docstat.gran.month': 'Month',
  'docstat.filter.all': 'All',
  'docstat.col.category': 'Category',
  'docstat.col.author': 'Author',
  'docstat.col.email': 'Email',
  'docstat.col.entries': 'New entries',
  'docstat.col.commits': 'Commits',
  'docstat.col.entry': 'Entry',
  'docstat.col.date': 'Date',
  'docstat.col.dir': 'Directory',
  'docstat.empty': 'No new docs in this range.',
  'docstat.dir_failed': 'Cannot stat directory (maybe not a git repo): {dir}',
  'docstat.truncated': 'Results truncated',
  'docstat.cat.solution': 'Solutions',
  'docstat.cat.rules': 'Rules',
  'docstat.cat.knowledge': 'Knowledge',
  'docstat.cat.experience': 'Experience',
  'docstat.cat.workflow': 'Workflow',
  'docstat.cat.skills': 'Skills',
```

- [ ] **Step 3: 校验 i18n**

Run: `npm.cmd run check:i18n`
Expected: PASS（无缺失/多余键、无硬编码中文）

- [ ] **Step 4: 提交**

```powershell
git add shared/i18n/zh-CN.js shared/i18n/en.js
git commit -m "i18n(docstats): 方案统计中英词条"
```

---

## Task 7: `DocStat.vue` 组件 + 接线（CodeStats / App）

**Files:**
- Create: `web/src/components/DocStat.vue`
- Create: `web/src/components/DocStat.test.ts`
- Modify: `web/src/components/CodeStats.vue`
- Modify: `web/src/App.vue`

- [ ] **Step 1: 写失败测试**

创建 `web/src/components/DocStat.test.ts`：

```ts
// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import DocStat from './DocStat.vue';

const RESULT = {
  range: { since: '2026-09-01', until: '2026-09-10' },
  categories: [{ key: 'knowledge', dir: 'D:/kb', ok: true }],
  entries: [{ category: 'knowledge', entry: 'a.md', isVersion: false, date: '2026-09-02T10:00:00', author: 'Ann', email: 'ann@x' }],
  commits: [{ category: 'knowledge', hash: 'h', short: 'h', author: 'Ann', email: 'ann@x', date: '2026-09-02T10:00:00', subject: 'c', files: [] }],
};

afterEach(() => vi.unstubAllGlobals());

describe('DocStat', () => {
  it('查询后渲染概览与按人表', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => RESULT })));
    const w = mountC(DocStat);
    await w.find('.go').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Ann');
    expect(w.findAll('.card').length).toBeGreaterThanOrEqual(2);
  });

  it('未配置目录显示提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ...RESULT, categories: [], entries: [], commits: [] }) })));
    const w = mountC(DocStat);
    await w.find('.go').trigger('click');
    await flushPromises();
    expect(w.text()).toContain(t('docstat.need_config'));
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm.cmd --prefix web run test -- DocStat`
Expected: FAIL — 找不到 `./DocStat.vue`

- [ ] **Step 3: 实现 `web/src/components/DocStat.vue`**

```vue
<script setup lang="ts">
import { ref, computed } from 'vue';
import { t } from '../i18n';
import {
  defaultDocRange, fetchDocStats, summarize, aggregateByAuthor, bucketTrend,
  type DocStatsResult, type DocStatGranularity, type DocStatMetric,
} from '../docStat';
import { toCsv, zipStamp, downloadZip } from '../csv';

const init = defaultDocRange();
const since = ref(init.since);
const until = ref(init.until);
const loading = ref(false);
const error = ref('');
const result = ref<DocStatsResult | null>(null);
const catFilter = ref('');
const authorFilter = ref('');
const metric = ref<DocStatMetric>('entries');
const granularity = ref<DocStatGranularity>('week');
const exporting = ref(false);

const CAT_KEYS = ['solution', 'rules', 'knowledge', 'experience', 'workflow', 'skills'];
function catLabel(key: string): string {
  return CAT_KEYS.includes(key) ? t('docstat.cat.' + key) : key;
}

const categories = computed(() => result.value?.categories ?? []);
const summary = computed(() => (result.value ? summarize(result.value.entries, result.value.commits, result.value.categories) : null));
const rows = computed(() => (result.value ? aggregateByAuthor(result.value.entries, result.value.commits) : []));
const detail = computed(() => {
  const list = result.value?.entries ?? [];
  return list
    .filter((e) => (!catFilter.value || e.category === catFilter.value)
      && (!authorFilter.value || (e.email || e.author) === authorFilter.value))
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date));
});
const trend = computed(() => {
  if (!result.value) return { buckets: [] as string[], series: [] as { key: string; values: number[] }[] };
  const items = metric.value === 'entries'
    ? result.value.entries.map((e) => ({ date: e.date, category: e.category }))
    : result.value.commits.map((c) => ({ date: c.date, category: c.category }));
  return bucketTrend(items, granularity.value, categories.value.map((c) => c.key));
});
const trendMax = computed(() => {
  let max = 1;
  for (const s of trend.value.series) for (const v of s.values) if (v > max) max = v;
  return max;
});
const failedCats = computed(() => categories.value.filter((c) => !c.ok));

async function run() {
  if (since.value > until.value) { error.value = t('gitstat.bad_range'); return; }
  loading.value = true;
  error.value = '';
  try {
    result.value = await fetchDocStats({ since: since.value, until: until.value });
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
}

async function exportCsv() {
  if (!result.value || !summary.value) return;
  exporting.value = true;
  try {
    const catRows = Object.entries(summary.value.byCategory).map(([k, v]) => [catLabel(k), v.entries, v.commits]);
    const authorRows = rows.value.map((r) => [r.author, r.email, r.entries, r.commits]);
    const entryRows = (result.value.entries || []).map((e) => [catLabel(e.category), e.entry, e.author, e.email, e.date]);
    await downloadZip(`docstat-${zipStamp()}.zip`, [
      { name: 'doc-overview.csv', content: toCsv([t('docstat.col.category'), t('docstat.col.entries'), t('docstat.col.commits')], catRows) },
      { name: 'doc-authors.csv', content: toCsv([t('docstat.col.author'), t('docstat.col.email'), t('docstat.col.entries'), t('docstat.col.commits')], authorRows) },
      { name: 'doc-entries.csv', content: toCsv([t('docstat.col.category'), t('docstat.col.entry'), t('docstat.col.author'), t('docstat.col.email'), t('docstat.col.date')], entryRows) },
    ]);
  } catch (e: any) {
    alert(t('codestat.export_failed', { msg: e?.message || String(e) }));
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div class="ds">
    <div class="form">
      <label class="fld"><span>{{ $t('gitstat.since') }}</span><input v-model="since" type="date" /></label>
      <label class="fld"><span>{{ $t('gitstat.until') }}</span><input v-model="until" type="date" /></label>
      <button class="go" :disabled="loading" @click="run">{{ loading ? $t('gitstat.querying') : $t('gitstat.query') }}</button>
      <button class="ghost" :disabled="exporting || !result" @click="exportCsv">{{ $t('codestat.export') }}</button>
    </div>

    <div v-if="error" class="err">{{ error }}</div>
    <div v-if="result && !categories.length" class="hint">{{ $t('docstat.need_config') }}</div>

    <div v-if="result && categories.length" class="res">
      <div v-for="c in failedCats" :key="c.key" class="warn">{{ $t('docstat.dir_failed', { dir: c.dir }) }}</div>

      <section v-if="summary" class="block">
        <h3 class="sub">{{ $t('docstat.summary') }}</h3>
        <div class="cards">
          <div class="card"><b>{{ summary.totalEntries }}</b><span>{{ $t('docstat.stat.entries') }}</span></div>
          <div class="card"><b>{{ summary.totalCommits }}</b><span>{{ $t('docstat.stat.commits') }}</span></div>
          <div v-for="c in categories" :key="c.key" class="card">
            <b>{{ summary.byCategory[c.key]?.entries || 0 }} / {{ summary.byCategory[c.key]?.commits || 0 }}</b>
            <span>{{ catLabel(c.key) }}</span>
          </div>
        </div>
      </section>

      <section class="block">
        <h3 class="sub">{{ $t('docstat.by_author') }}</h3>
        <table class="tbl">
          <thead><tr>
            <th>{{ $t('docstat.col.author') }}</th>
            <th>{{ $t('docstat.col.email') }}</th>
            <th>{{ $t('docstat.col.entries') }}</th>
            <th>{{ $t('docstat.col.commits') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.author + r.email">
              <td>{{ r.author }}</td>
              <td class="mono">{{ r.email }}</td>
              <td>{{ r.entries }}</td>
              <td>{{ r.commits }}</td>
            </tr>
            <tr v-if="!rows.length"><td colspan="4" class="empty">{{ $t('docstat.empty') }}</td></tr>
          </tbody>
        </table>
      </section>

      <section class="block">
        <h3 class="sub">{{ $t('docstat.trend') }}</h3>
        <div class="trendctrl">
          <label class="fld"><span>{{ $t('docstat.trend.metric') }}</span>
            <select v-model="metric">
              <option value="entries">{{ $t('docstat.trend.entries') }}</option>
              <option value="commits">{{ $t('docstat.trend.commits') }}</option>
            </select>
          </label>
          <div class="grans">
            <button v-for="g in (['day','week','month'] as DocStatGranularity[])" :key="g" class="gr" :class="{ on: granularity === g }" @click="granularity = g">{{ $t('docstat.gran.' + g) }}</button>
          </div>
        </div>
        <div v-if="trend.buckets.length" class="chart">
          <div v-for="(b, i) in trend.buckets" :key="b" class="col">
            <div class="bars">
              <div v-for="s in trend.series" :key="s.key" class="seg" :class="'c-' + s.key" :style="{ height: Math.round((s.values[i] / trendMax) * 100) + '%' }" :title="catLabel(s.key) + ': ' + s.values[i]"></div>
            </div>
            <span class="xlab">{{ b }}</span>
          </div>
        </div>
        <div v-else class="empty">{{ $t('docstat.empty') }}</div>
        <div class="legend">
          <span v-for="s in trend.series" :key="s.key" class="lg"><i :class="'c-' + s.key"></i>{{ catLabel(s.key) }}</span>
        </div>
      </section>

      <section class="block">
        <h3 class="sub">{{ $t('docstat.details') }}</h3>
        <div class="filters">
          <select v-model="catFilter">
            <option value="">{{ $t('docstat.filter.all') }}</option>
            <option v-for="c in categories" :key="c.key" :value="c.key">{{ catLabel(c.key) }}</option>
          </select>
          <select v-model="authorFilter">
            <option value="">{{ $t('docstat.filter.all') }}</option>
            <option v-for="r in rows" :key="r.author + r.email" :value="r.email || r.author">{{ r.author }}</option>
          </select>
        </div>
        <table class="tbl">
          <thead><tr>
            <th>{{ $t('docstat.col.category') }}</th>
            <th>{{ $t('docstat.col.entry') }}</th>
            <th>{{ $t('docstat.col.author') }}</th>
            <th>{{ $t('docstat.col.date') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="e in detail" :key="e.category + e.entry">
              <td>{{ catLabel(e.category) }}</td>
              <td class="mono">{{ e.entry }}</td>
              <td>{{ e.author }}</td>
              <td>{{ e.date.slice(0, 10) }}</td>
            </tr>
            <tr v-if="!detail.length"><td colspan="4" class="empty">{{ $t('docstat.empty') }}</td></tr>
          </tbody>
        </table>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ds { display: flex; flex-direction: column; min-width: 0; padding: 12px; gap: 12px; }
.form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.fld { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--tx3); }
.fld input, .fld select { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 13px; }
.go { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 9px 36px; font-size: 14px; font-weight: 600; cursor: pointer; margin-left: auto; }
.go:disabled { opacity: .6; cursor: default; }
.ghost { background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 9px 18px; font-size: 13px; cursor: pointer; }
.err { padding: 6px 10px; border-radius: 4px; background: color-mix(in srgb, var(--err) 15%, transparent); color: var(--err); font-size: 12px; }
.warn { padding: 6px 10px; border-radius: 4px; background: color-mix(in srgb, var(--warn) 15%, transparent); color: var(--warn); font-size: 12px; word-break: break-all; }
.hint { padding: 10px; color: var(--tx3); font-size: 13px; }
.res { display: flex; flex-direction: column; gap: 16px; }
.block { display: flex; flex-direction: column; gap: 8px; }
.sub { color: var(--tx1); font-size: 13px; margin: 0; }
.cards { display: flex; flex-wrap: wrap; gap: 8px; }
.card { display: flex; flex-direction: column; align-items: center; min-width: 72px; padding: 6px 12px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); }
.card b { font-size: 18px; color: var(--tx1); }
.card span { font-size: 11px; color: var(--tx3); }
.tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
.tbl th, .tbl td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--bd2); }
.tbl th { color: var(--tx3); font-weight: 600; }
.mono { font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.empty { color: var(--tx4); text-align: center; }
.trendctrl { display: flex; align-items: flex-end; gap: 14px; }
.grans { display: flex; gap: 4px; }
.gr { background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.gr.on { color: var(--ac2); border-color: var(--ac2); }
.chart { display: flex; align-items: flex-end; gap: 6px; height: 160px; padding: 8px 0; overflow-x: auto; }
.col { display: flex; flex-direction: column; align-items: center; min-width: 34px; flex: 1; height: 100%; justify-content: flex-end; }
.bars { display: flex; flex-direction: column-reverse; width: 100%; height: 100%; justify-content: flex-start; }
.seg { width: 100%; min-height: 1px; }
.xlab { font-size: 10px; color: var(--tx4); margin-top: 4px; white-space: nowrap; }
.legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11px; color: var(--tx3); }
.lg { display: inline-flex; align-items: center; gap: 4px; }
.lg i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.c-solution, .lg .c-solution { background: #7c3aed; }
.c-rules, .lg .c-rules { background: #dc2626; }
.c-knowledge, .lg .c-knowledge { background: #2563eb; }
.c-experience, .lg .c-experience { background: #16a34a; }
.c-workflow, .lg .c-workflow { background: #d97706; }
.c-skills, .lg .c-skills { background: #0891b2; }
.filters { display: flex; gap: 8px; }
.filters select { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 12px; }
</style>
```

- [ ] **Step 4: 运行组件测试确认通过**

Run: `npm.cmd --prefix web run test -- DocStat`
Expected: PASS

- [ ] **Step 5: 接线 `CodeStats.vue`**

在 `web/src/components/CodeStats.vue`：

1) 导入区 `import TokenStatsView from '../collaboration/TokenStatsView.vue';` 下一行加：

```ts
import DocStat from './DocStat.vue';
```

2) 把 `type StatTab = 'code' | 'group' | 'token' | 'docs';` 改为：

```ts
type StatTab = 'code' | 'group' | 'token' | 'docs' | 'docstats';
```

3) 把 `const topTabs: StatTab[] = ['docs', 'group', 'token', 'code'];` 改为：

```ts
const topTabs: StatTab[] = ['docstats', 'docs', 'group', 'token', 'code'];
```

4) 在模板里 `<section v-else class="pane scroll"><TokenStatsView /></section>` 之前插入：

```html
    <section v-else-if="tab === 'docstats'" class="pane scroll"><DocStat /></section>
```

- [ ] **Step 6: 接线 `App.vue` 的 hash 路由**

1) 把 `type StatTab = 'code' | 'group' | 'token' | 'docs';` 改为：

```ts
type StatTab = 'code' | 'group' | 'token' | 'docs' | 'docstats';
```

2) 把 `if (r === 'stat') statTab.value = sub === 'group' || sub === 'token' || sub === 'docs' ? sub : 'code';` 改为：

```ts
  if (r === 'stat') statTab.value = sub === 'group' || sub === 'token' || sub === 'docs' || sub === 'docstats' ? sub : 'code';
```

- [ ] **Step 7: 类型检查**

Run: `npm.cmd --prefix web run typecheck`
Expected: PASS（无类型错误）

- [ ] **Step 8: 提交**

```powershell
git add web/src/components/DocStat.vue web/src/components/DocStat.test.ts web/src/components/CodeStats.vue web/src/App.vue
git commit -m "feat(docstats): 方案统计页签与四视图"
```

---

## Task 8: 全量验证

**Files:** 无（仅运行命令）

- [ ] **Step 1: 后端测试**

Run: `npm.cmd run test:server`
Expected: PASS（含 `doc-stats.test.js`、`http-api.test.js` 新增用例）

- [ ] **Step 2: 前端测试**

Run: `npm.cmd run test:web`
Expected: PASS（含 `docStat.test.ts`、`DocStat.test.ts`）

- [ ] **Step 3: 类型检查**

Run: `npm.cmd run typecheck`
Expected: PASS

- [ ] **Step 4: i18n 检查**

Run: `npm.cmd run check:i18n`
Expected: PASS

- [ ] **Step 5: 敏感信息扫描（提交前，AGENTS 强制）**

```powershell
git grep -n -I -E "https?://[^/]+:[^/]+@|ghp_|github_pat_|glpat_|-----BEGIN [A-Z ]*PRIVATE KEY-----"
git ls-files env
```

Expected: 第一条无真实凭据命中；`git ls-files env` 输出为空。

- [ ] **Step 6: 手工冒烟（可选，需启动 dev）**

`npm.cmd run dev` 后打开 http://localhost:5173 → 统计页 → 「方案统计」：先在「代码生成流水线」配置文档目录，再点查询，确认概览/按人/明细/趋势有数据；改配置后重查结果随配置变化；未配置时显示提示。

---

## Self-Review（已核对）

- **Spec 覆盖**：新增页签（Task 7）、数据来源=流水线配置（Task 4）、时间=git 提交时间（Task 2/3）、新增条目+提交数（Task 2/3/5）、按 git 作者（Task 1/2/5）、四视图（Task 7）、i18n（Task 6）、边界（Task 2/4/7）、测试（Task 1-8）均有对应任务。
- **占位符**：无 TBD/TODO；每个代码步骤给出完整代码。
- **类型一致性**：`DocStatEntry/DocStatCommit/DocStatCategory/DocStatsResult` 在 docStat.ts 定义，DocStat.vue 与测试命名一致；后端返回字段 `categories/entries/commits` 与前端类型一致；`kind: 'version' | 'files'` 在路由与模块间一致。
- **说明**：`us-monitor-state.js` 仍保留自己的私有 `usRefOfPath`，本计划未改动它（避免波及既有逻辑）；如需后续统一再单独重构。
