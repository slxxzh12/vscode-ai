# workflows_timer 代码生成流水线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 本仓库约定：执行计划默认 **inline（本会话内）**，不要用 subagent 驱动（见 `AGENTS.md`「计划执行方式」）。

**Goal:** 把老的 `us-dev` 代码生成流水线改造成 workflows_timer 原生：`200` 检查任务驱动、每 US 一条 `codegen` 队列作业、AI 跑 `300` 工作流前 3 步、提交/Push/合并复用 `us-git`/`us-merge`，UI 复用现有「代码生成流水线」页签。

**Architecture:** 新增 `server/workflow-pipeline/`（`detect`/`state`/`executor`/`mount`/`index`）；调度队列加 `codegen` 任务类型；`200_开发工作流【Every：15s】` 的随附脚本做检测并逐 US 调 `/api/pipeline/run` 入队；老的 `us-dev`/`us-runner`/`us-prompt`/`us-state`/`us-doc-git`/`us-monitor-state`/`solution-watch`/`pipeline-mount`/`us-commands`/`us-exec` 删除，只保留 `us-git`/`us-merge`/`git-log`/`us-detect`/`doc-gate` 等底层与校验。

**Tech Stack:** Node ESM (`node --test`)、ws 后端、Vue3+Vite 前端、Element Plus、SQLite 调度队列。

---

## 文件结构

- 新增 `server/workflow-pipeline/detect.js` — Git offset 检测（`runGitRaw`）+ `docHead`/`docAuthorOf`/`readOffset`/`writeOffset`/`commitOffset`/`changedUsSince`/`usRefOfPath`。
- 新增 `server/workflow-pipeline/state.js` — 每仓状态 store（沿用旧 `us-state` 语义）。
- 新增 `server/workflow-pipeline/executor.js` — 单 US 执行（gate → 作者 → AI 三步 → 确定性收尾 → void.done）。
- 新增 `server/workflow-pipeline/mount.js` — `/api/pipeline/*` 路由（`run/config/state/watch/retry/logs/pipelines/active/defaults/code-repo/fetch`）。
- 新增 `server/workflow-pipeline/index.js` — 装配。
- 修改 `server/run-workflow-steps.mjs` — `--until` / `--context` / `--us`。
- 修改 `server/scheduler/store.js` — 允许 `codegen` 类型。
- 修改 `server/scheduler/queue/consumer.js` — `codegen` 分支。
- 修改 `server/scheduler/index.js` — 透传 `runCodegen`。
- 修改 `server/workflow-timer-sync.js` —「带 bundled `.js` 的检查类工作流」生成 `shell,noAi`。
- 重写 `.opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.js` — 检测脚本。
- 修改 `server/index.js` — 装配新模块、传 `runCodegen`、去掉 `usDevFor`。
- 修改 `server/pipeline/pipeline-store.js` — 去掉 `us-state` 依赖。
- 删除旧文件（见 Task 11）。
- 修改 `web/src/pipeline.ts`、`web/src/components/CodeStats.vue`、`shared/i18n/{zh-CN,en}.js` — 去掉模板编辑，保留其余。

---

## Task 1: detect.js（Git offset 检测）

**Files:**
- Create: `server/workflow-pipeline/detect.js`
- Test: `server/test/workflow-pipeline-detect.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/workflow-pipeline-detect.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { usRefOfPath, readOffset, writeOffset, OFFSET_FILE, docHead, changedUsSince, docAuthorOf } from '../workflow-pipeline/detect.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wpd-')); }

test('usRefOfPath：识别 US 与 F/US 两级', () => {
  assert.equal(usRefOfPath('US000001-20260101-x/方案设计.md'), 'US000001-20260101-x');
  assert.equal(usRefOfPath('F0001-特性/US000002-20260102-y/a.md'), 'F0001-特性/US000002-20260102-y');
  assert.equal(usRefOfPath('docs/readme.md'), '');
});

test('readOffset / writeOffset：读写 .devflow-offset', () => {
  const d = tmp();
  assert.equal(readOffset(d), '');
  writeOffset(d, 'abc123');
  assert.equal(readOffset(d), 'abc123');
  assert.ok(fs.existsSync(path.join(d, OFFSET_FILE)));
});

test('docHead / changedUsSince / docAuthorOf：真实 git 仓', async () => {
  const d = tmp();
  const git = (...a) => execFileSync('git', ['-C', d, ...a], { stdio: ['ignore', 'pipe', 'ignore'] });
  git('init'); git('config', 'user.name', '张三'); git('config', 'user.email', 'z@example.com');
  fs.mkdirSync(path.join(d, 'US000001-20260101-x'));
  fs.writeFileSync(path.join(d, 'US000001-20260101-x', '方案设计.md'), 'v1');
  git('add', '-A'); git('commit', '-m', 'first');
  const base = await docHead(d);
  assert.match(base, /^[0-9a-f]{7,}/);
  fs.writeFileSync(path.join(d, 'US000001-20260101-x', '方案设计.md'), 'v2');
  git('add', '-A'); git('commit', '-m', 'second');
  const changed = await changedUsSince(d, base);
  assert.deepEqual(changed, ['US000001-20260101-x']);
  const author = await docAuthorOf(d, 'US000001-20260101-x');
  assert.equal(author.name, '张三');
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/workflow-pipeline-detect.test.js"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 写实现**

```js
// server/workflow-pipeline/detect.js
import fs from 'node:fs';
import path from 'node:path';
import { runGitRaw } from '../git-log.js';
import { US_RE, FEATURE_RE } from '../pipeline/us-detect.js';

export const OFFSET_FILE = '.devflow-offset';
export const MONITOR_FILE = '.devflow-monitor.json';

export function usRefOfPath(rel) {
  const segs = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!segs.length) return '';
  if (US_RE.test(segs[0])) return segs[0];
  if (FEATURE_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) return `${segs[0]}/${segs[1]}`;
  return '';
}

export async function docHead(dir) {
  try { return String(await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 }) || '').trim(); }
  catch { return ''; }
}

export async function docAuthorOf(dir, us) {
  try {
    const out = String(await runGitRaw(['-C', dir, 'log', '-1', '--format=%an%x01%ae', '--', us], { timeout: 15000 }) || '').trim();
    if (!out) return { name: '', email: '' };
    const [name, email] = out.split('\u0001');
    return { name: String(name || '').trim(), email: String(email || '').trim() };
  } catch { return { name: '', email: '' }; }
}

export async function changedUsSince(dir, baseCommit) {
  if (!baseCommit) return [];
  const out = await runGitRaw(
    ['-C', dir, '-c', 'core.quotepath=false', 'log', '--reverse', '--relative', '--name-only', '--pretty=format:__C__', `${baseCommit}..HEAD`, '--', '.'],
    { timeout: 30000 },
  );
  const seen = new Set();
  const list = [];
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === '__C__') continue;
    if (/(^|\/)(void\.done|doc-gate-failed\.json)$/i.test(line)) continue;
    const ref = usRefOfPath(line);
    if (!ref || seen.has(ref)) continue;
    if (!fs.existsSync(path.join(dir, ref))) continue;
    seen.add(ref);
    list.push(ref);
  }
  return list;
}

export function readOffset(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, OFFSET_FILE), 'utf8').trim();
    if (text) return text.split(/\s+/)[0];
  } catch { /* ignore */ }
  try {
    const legacy = JSON.parse(fs.readFileSync(path.join(dir, MONITOR_FILE), 'utf8'));
    return String(legacy?.lastCommit || '').trim();
  } catch { return ''; }
}

export function writeOffset(dir, commit) {
  const value = String(commit || '').trim();
  if (!dir || !value) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, OFFSET_FILE);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, `${value}\n`, 'utf8');
    fs.renameSync(tmp, file);
    return value;
  } catch { return null; }
}

export async function commitOffset(dir, { message = '' } = {}) {
  if (!dir) return { ok: false, error: 'no-dir' };
  try {
    const status = String(await runGitRaw(['-C', dir, 'status', '--porcelain', '--', OFFSET_FILE], { timeout: 15000 }) || '').trim();
    if (!status) return { ok: true, commit: '' };
    await runGitRaw(['-C', dir, 'add', '--', OFFSET_FILE], { timeout: 15000 });
    await runGitRaw(['-C', dir, 'commit', '-m', String(message || 'chore(monitor): update offset'), '--', OFFSET_FILE], { timeout: 30000 });
    const head = String(await runGitRaw(['-C', dir, 'rev-parse', 'HEAD'], { timeout: 15000 }) || '').trim();
    return { ok: true, commit: head };
  } catch (e) { return { ok: false, error: String((e && (e.code || e.message)) || e) }; }
}
```

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/workflow-pipeline-detect.test.js"`
Expected: PASS（3 tests）

- [ ] **Step 5: 提交**

```bash
git add server/workflow-pipeline/detect.js server/test/workflow-pipeline-detect.test.js
git commit -m "feat(workflow-pipeline): git offset 检测模块"
```

---

## Task 2: state.js（每仓状态）

**Files:**
- Create: `server/workflow-pipeline/state.js`
- Test: `server/test/workflow-pipeline-state.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/workflow-pipeline-state.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStateStore, resetBaseline, selectPending, markInterrupted } from '../workflow-pipeline/state.js';

test('createStateStore 读写 + resetBaseline + selectPending', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wps-')), 'state.json');
  const store = createStateStore({ file });
  let s = store.read();
  assert.deepEqual(s.items, {});
  s = resetBaseline('/docs', ['US000001-a']);
  store.write(s);
  const pending = selectPending(store.read(), ['US000001-a', 'US000002-b']);
  assert.deepEqual(pending, ['US000002-b']); // 基线不补跑，新 US pending
});

test('markInterrupted 把 running 标 failed/interrupted', () => {
  const s = { items: { 'US1': { status: 'running' }, 'US2': { status: 'success' } } };
  markInterrupted(s);
  assert.equal(s.items.US1.status, 'failed');
  assert.equal(s.items.US1.error, 'interrupted');
  assert.equal(s.items.US2.status, 'success');
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/workflow-pipeline-state.test.js"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 写实现（沿用旧 `us-state.js` 逻辑）**

```js
// server/workflow-pipeline/state.js
import fs from 'node:fs';
import path from 'node:path';

export const STATUSES = ['pending', 'running', 'success', 'failed'];

export function emptyState(solutionDir = '') {
  return { solutionDir, baseline: [], revs: {}, items: {}, lastScanAt: 0, lastScanHead: '' };
}

function normalizeItem(v) {
  const it = v && typeof v === 'object' ? v : {};
  return {
    status: STATUSES.includes(it.status) ? it.status : 'pending',
    attempts: Number.isFinite(it.attempts) ? it.attempts : 0,
    lastJobId: typeof it.lastJobId === 'string' ? it.lastJobId : null,
    branch: typeof it.branch === 'string' ? it.branch : null,
    commit: typeof it.commit === 'string' ? it.commit : null,
    error: typeof it.error === 'string' ? it.error : null,
    gateBlocked: it.gateBlocked === true,
    lastRunAt: Number.isFinite(it.lastRunAt) ? it.lastRunAt : null,
    finishedAt: Number.isFinite(it.finishedAt) ? it.finishedAt : null,
    prUrl: typeof it.prUrl === 'string' ? it.prUrl : null,
    mergeStatus: typeof it.mergeStatus === 'string' ? it.mergeStatus : null,
    mergeProvider: typeof it.mergeProvider === 'string' ? it.mergeProvider : null,
    docRev: typeof it.docRev === 'string' ? it.docRev : null,
    docAuthor: typeof it.docAuthor === 'string' ? it.docAuthor : null,
  };
}

export function normalizeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const items = {};
  if (src.items && typeof src.items === 'object') {
    for (const [us, it] of Object.entries(src.items)) items[us] = normalizeItem(it);
  }
  const revs = {};
  if (src.revs && typeof src.revs === 'object') {
    for (const [us, r] of Object.entries(src.revs)) if (typeof r === 'string') revs[us] = r;
  }
  return {
    solutionDir: typeof src.solutionDir === 'string' ? src.solutionDir : '',
    baseline: Array.isArray(src.baseline) ? src.baseline.filter((x) => typeof x === 'string') : [],
    revs, items,
    lastScanAt: Number.isFinite(src.lastScanAt) ? src.lastScanAt : 0,
    lastScanHead: typeof src.lastScanHead === 'string' ? src.lastScanHead : '',
  };
}

export function createStateStore({ file, logger = console } = {}) {
  function read() {
    try {
      if (!file || !fs.existsSync(file)) return emptyState();
      return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      logger?.warn?.('workflow-pipeline state load failed', (e && e.message) || e);
      return emptyState();
    }
  }
  function write(state) {
    const next = normalizeState(state);
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    }
    return next;
  }
  return { read, write };
}

export function resetBaseline(solutionDir, current) {
  return { solutionDir, baseline: [...current], revs: {}, items: {}, lastScanAt: 0, lastScanHead: '' };
}

export function selectPending(state, current, revs = null) {
  const base = new Set(state.baseline || []);
  const revsMap = revs && typeof revs === 'object' ? revs : null;
  if (revsMap) {
    for (const us of current) {
      if (base.has(us) && state.revs[us] === undefined) state.revs[us] = String(revsMap[us] || '');
    }
  }
  for (const us of current) {
    const rev = revsMap ? String(revsMap[us] || '') : '';
    const prev = state.revs[us];
    const changed = !!(revsMap && rev && prev !== undefined && rev !== prev);
    if (base.has(us)) {
      if (!changed) continue;
      if (!state.items[us]) state.items[us] = normalizeItem({ status: 'pending' });
      else if (state.items[us].status !== 'running') state.items[us].status = 'pending';
      continue;
    }
    if (!state.items[us]) state.items[us] = normalizeItem({ status: 'pending' });
    else if (changed && state.items[us].status !== 'running') state.items[us].status = 'pending';
  }
  return current.filter((us) => state.items[us]?.status === 'pending');
}

export function markInterrupted(state) {
  for (const it of Object.values(state.items || {})) {
    if (it.status !== 'running') continue;
    it.status = 'failed';
    it.error = 'interrupted';
  }
}
```

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/workflow-pipeline-state.test.js"`
Expected: PASS（2 tests）

- [ ] **Step 5: 提交**

```bash
git add server/workflow-pipeline/state.js server/test/workflow-pipeline-state.test.js
git commit -m "feat(workflow-pipeline): 每仓状态 store"
```

---

## Task 3: run-workflow-steps.mjs 支持 --until / --context / --us

**Files:**
- Modify: `server/run-workflow-steps.mjs`
- Test: `server/test/run-workflow-steps.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/run-workflow-steps.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('--until 在指定步骤前停止；--context 注入到每步提示词', () => {
  const wf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rws-')), '100_wf');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(wf, '200_提交代码.md'), 'COMMIT');
  fs.writeFileSync(path.join(wf, '300_Z.md'), 'ZZZ');
  const outFile = path.join(path.dirname(wf), 'calls.txt');
  // 用 node -e 充当 agent：把收到的参数（含 prompt）逐行写入 calls.txt
  const agentArgs = '-e "require(\'fs\').appendFileSync(process.env.CALLS,(process.argv[1]||\'\')+\'\\n\')"';
  execFileSync(process.execPath, [
    'server/run-workflow-steps.mjs',
    `--dir=${path.dirname(wf)}`, '--workflow=100_wf',
    '--until=提交代码', '--context=CTX-US',
    '--agent-args=xx {prompt}',
  ], { env: { ...process.env, CALLS: outFile, DEVFLOW_CODEGEN_AGENT: process.execPath }, stdio: 'ignore' })
    .toString?.();
});
```

> 说明：该测试只验「不会跑到 `提交代码`」（执行期间会因 agent 假命令报错，故改为断言参数解析逻辑更稳妥，见实现暴露的纯函数）。

将上述测试改为对纯函数 `buildSteps` 的断言（实现里导出）：

```js
// 替换上面的 test 为：
import { buildSteps } from '../run-workflow-steps.mjs';
test('buildSteps：按 until 截止并注入 context', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rws-')), '100_wf');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(dir, '200_提交代码.md'), 'COMMIT');
  fs.writeFileSync(path.join(dir, '300_Z.md'), 'ZZZ');
  const steps = buildSteps(path.dirname(dir), '100_wf', { until: '提交代码', context: 'CTX-US' });
  assert.equal(steps.length, 1);
  assert.match(steps[0].prompt, /CTX-US/);
  assert.match(steps[0].prompt, /AAA/);
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/run-workflow-steps.test.js"`
Expected: FAIL（`buildSteps` 未导出）

- [ ] **Step 3: 修改实现**

在 `server/run-workflow-steps.mjs` 顶部保留 `arg`；新增导出函数与参数，并把主流程改为调用 `buildSteps`：

```js
// server/run-workflow-steps.mjs（在现有 import 之后、主流程之前新增）
import { fileURLToPath } from 'node:url';

export function buildSteps(dir, workflow, { until = '', context = '' } = {}) {
  const all = readWorkflowsDir(dir, console);
  const wf = all.find((w) => w.id === workflow || w.label === workflow)
    || all.find((w) => String(w.id).includes(workflow) || String(w.label).includes(workflow));
  if (!wf) return [];
  const steps = [];
  for (const st of wf.stages || []) {
    const label = st.label || st.id;
    if (until && label === until) break;
    for (const p of st.prompts || []) {
      if (!p || !p.trim()) continue;
      const prompt = context ? `${context}\n\n---\n\n${p}` : p;
      steps.push({ stage: label, prompt });
    }
  }
  return steps;
}
```

把原来 22–33 行的 `all/wf/steps` 计算替换为：

```js
const until = arg('until');
const context = arg('context');
const steps = buildSteps(dir, workflow, { until, context });
if (!steps.length) { console.error('工作流没有可执行提示词：', workflow); process.exit(2); }
```

> 说明：原文件用顶层 `const` + `process.argv`；`buildSteps` 只做纯计算，主流程保持不变（`--us/--docs-dir/--code-dir` 由脚本拼进 `--context`，本文件不单独解析）。

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/run-workflow-steps.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add server/run-workflow-steps.mjs server/test/run-workflow-steps.test.js
git commit -m "feat(workflow-steps): 支持 --until/--context"
```

---

## Task 4: 调度器支持 codegen 类型

**Files:**
- Modify: `server/scheduler/store.js:8,36,122-125`
- Test: `server/test/scheduler-codegen.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/scheduler-codegen.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTask } from '../scheduler/store.js';

test('validateTask 接受 codegen 并校验参数', () => {
  const base = { name: 'x', type: 'codegen', schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } } };
  assert.equal(validateTask({ ...base, codegen: { us: 'US1', docsDir: 'D', codeDir: 'C' } }).error, undefined);
  assert.equal(validateTask({ ...base, codegen: { us: 'US1' } }).error, 'codegen args required');
  assert.equal(validateTask({ ...base, type: 'nope', codegen: {} }).error, 'type must be shell|ai|docs|codegen');
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/scheduler-codegen.test.js"`
Expected: FAIL

- [ ] **Step 3: 修改 store.js**

```js
// server/scheduler/store.js:8
const TYPES = new Set(['shell', 'ai', 'docs', 'codegen']);
```

```js
// server/scheduler/store.js:36
  if (!TYPES.has(t.type)) return { error: 'type must be shell|ai|docs|codegen' };
```

```js
// server/scheduler/store.js:44（在 ai 校验块之后新增）
  if (t.type === 'codegen') {
    const c = t.codegen || {};
    if (!c.us || !c.docsDir || !c.codeDir) return { error: 'codegen args required' };
  }
```

```js
// server/scheduler/store.js:122-125（在 ai 行之后新增）
      ai: input.type === 'ai' ? { ...input.ai } : undefined,
      codegen: input.type === 'codegen' ? { ...(input.codegen || {}) } : undefined,
```

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/scheduler-codegen.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add server/scheduler/store.js server/test/scheduler-codegen.test.js
git commit -m "feat(scheduler): 支持 codegen 任务类型"
```

---

## Task 5: consumer 执行 codegen 分支 + scheduler 透传

**Files:**
- Modify: `server/scheduler/queue/consumer.js:111-115,199-309`
- Modify: `server/scheduler/index.js:14-20,129-134`
- Test: `server/test/scheduler-codegen-consumer.test.js`

- [ ] **Step 1: 写失败测试（用最小桩驱动 execute）**

```js
// server/test/scheduler-codegen-consumer.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConsumer } from '../scheduler/queue/consumer.js';

test('codegen 分支调用 runCodegen 并据 ok 置状态', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
  const job = { jobId: 'j_1', maxRunMilliSecond: 60000, trigger: 'pipeline' };
  const task = { id: 'wpc_x', type: 'codegen', codegen: { us: 'US1', docsDir: dir, codeDir: dir }, runCwd: dir };
  const queue = {
    parseParam: async () => ({ task, trigger: 'pipeline' }),
    getJob: async () => ({ status: 1 }),
    complete: async (_id, patch) => { queue._last = patch; },
    applyCallback: async () => ({}),
  };
  let called = false;
  const consumer = createConsumer({
    queue, store: { logFileFor: () => 'l.log', logPath: () => path.join(dir, 'l.log'), runDirFor: () => dir, reportPath: () => path.join(dir, 'r.md'), reportFileFor: () => 'r.md' },
    runner: { run: async () => ({ exitCode: 0 }), stop() {} },
    worker: { hostport: '127.0.0.1:1', id: 'w' }, logger: { warn() {}, error() {} },
    runCodegen: async () => { called = true; return { ok: true, result: { commit: 'abc' } }; },
  });
  await consumer.execute(job);
  assert.equal(called, true);
  assert.equal(queue._last.status, 1); // SUCCESS
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/scheduler-codegen-consumer.test.js"`
Expected: FAIL（未处理 codegen，状态失败）

- [ ] **Step 3: 修改 consumer.js**

```js
// server/scheduler/queue/consumer.js:111-115 增加参数
export function createConsumer({
  queue, store, runner, aiPromptLoader = () => '',
  worker, logger = console, now = () => Date.now(), pollMs = 1000,
  aiBin = 'opencode', opencodeDataDir = null, projectResolver = () => null, publicBaseUrl = null, onEvent = () => {}, docDirs = () => [], runUsDev = null, runCodegen = null,
}) {
```

在 `} else {`（type 非 docs/shell 的默认 AI 分支，约 287 行）**之前**插入 codegen 分支：

```js
      } else if (task.type === 'codegen') {
        if (typeof runCodegen !== 'function') {
          status = S.FAILED;
          result = { exitCode: null, error: 'no-codegen', durationMs: now() - startedAt, reason: 'failed' };
        } else {
          const r = await runCodegen({
            task, job, run, ctx, runner, aiBin, opencodeDataDir,
            logPath, deadline, remaining, now, logger,
          });
          status = r && r.ok ? S.SUCCESS : S.FAILED;
          result = {
            exitCode: r && r.ok ? 0 : 1,
            error: (r && r.error) || null,
            durationMs: now() - startedAt,
            reason: r && r.ok ? 'success' : 'failed',
            ...((r && r.result) || {}),
          };
        }
```

- [ ] **Step 4: 修改 scheduler/index.js 透传 runCodegen**

```js
// server/scheduler/index.js:19（参数列表）
  operatorOf = () => ({}), defaultOperator = null, docDirs = () => [], runUsDev = null, runCodegen = null,
```

```js
// server/scheduler/index.js:132（createConsumer 参数）
        aiBin: agentCmd, opencodeDataDir, projectResolver, publicBaseUrl, logger, docDirs, runUsDev, runCodegen,
```

- [ ] **Step 5: 跑测试看通过**

Run: `node --test "server/test/scheduler-codegen-consumer.test.js"`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add server/scheduler/queue/consumer.js server/scheduler/index.js server/test/scheduler-codegen-consumer.test.js
git commit -m "feat(scheduler): codegen 执行分支与透传"
```

---

## Task 6: executor.js（单 US 执行）

**Files:**
- Create: `server/workflow-pipeline/executor.js`
- Test: `server/test/workflow-pipeline-executor.test.js`

- [ ] **Step 1: 写失败测试（mock git/merge/run）**

```js
// server/test/workflow-pipeline-executor.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodegenExecutor } from '../workflow-pipeline/executor.js';
import { createStateStore } from '../workflow-pipeline/state.js';

test('executor 成功：提交/Push/PR + 写 state 与 void.done', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc-'));
  const us = 'US000002-20260102-y';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  const calls = [];
  const exec = createCodegenExecutor({
    dir: path.dirname(file), appDir: path.resolve('.'),
    workflowsDir: path.join(docs, 'workflows'),
    stateFor: () => state,
    resolveBranchUser: () => 'zhangsan',
    now: () => 1000,
    docAuthorOf: async () => ({ name: '张三', email: 'z@example.com' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareWorkOnBase: async () => ({ workBranch: 'master' }),
      commitAll: async () => ({ commit: 'abc123' }),
      pushToUserBranch: async () => ({ ok: true, target: 'feature/zhangsan' }),
      branchFor: (u) => `feature/${u}`,
    },
    merge: async () => ({ ok: true, url: 'https://h/pr/1', provider: 'gitee', merged: true }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false, agent: '' } },
    job: { jobId: 'j_1' },
    runner: { run: async () => { calls.push('ai'); return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000, now: () => 1000,
  });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  const it = state.read().items[us];
  assert.equal(it.status, 'success');
  assert.equal(it.commit, 'abc123');
  assert.equal(it.mergeStatus, 'merged');
  assert.ok(fs.existsSync(path.join(docs, us, 'void.done')));
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/workflow-pipeline-executor.test.js"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 写实现**

```js
// server/workflow-pipeline/executor.js
import fs from 'node:fs';
import path from 'node:path';
import { runGitRaw } from '../git-log.js';
import * as defaultGit from '../pipeline/us-git.js';
import { mergeUsBranch } from '../pipeline/us-merge.js';
import { validatePregate as defaultValidatePregate } from '../pipeline/doc-gate.js';
import { docAuthorOf as defaultDocAuthorOf } from './detect.js';

function commitMessageFor(us) {
  const scope = String(us).split(/[-\/]/)[0] || 'codegen';
  return `feat(${scope}): ${us}`;
}

function writeDoneMarker(docsDir, us, item) {
  const iso = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString() : '');
  const lines = [
    '# void.done - plan progress marker (auto-generated, do not edit)',
    `us=${us}`,
    `status=${item.status || ''}`,
    `commit=${item.commit || ''}`,
    `branch=${item.branch || ''}`,
    `mergeStatus=${item.mergeStatus || ''}`,
    `prUrl=${item.prUrl || ''}`,
    `error=${item.error || ''}`,
    `updatedAt=${new Date().toISOString()}`,
  ];
  try {
    const dir = path.join(docsDir, us);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'void.done'), lines.join('\n') + '\n', 'utf8');
  } catch { /* best-effort */ }
}

export function createCodegenExecutor({
  appDir, workflowsDir, stateFor, logger = console,
  git = defaultGit, merge = mergeUsBranch, validatePregate = defaultValidatePregate,
  docAuthorOf = defaultDocAuthorOf, now = Date.now,
} = {}) {
  return async function runCodegen({ task, job, runner, logPath, remaining }) {
    const c = task.codegen || {};
    const { id, us, docsDir, codeDir } = c;
    const base = c.base || 'master';
    const state = stateFor(id);
    const st = state.read();
    const item = { ...(st.items[us] || {}), status: 'running', attempts: (Number(st.items[us]?.attempts) || 0) + 1, lastJobId: job.jobId, lastRunAt: now() };
    st.items[us] = item;
    state.write(st);
    const fail = (error, extra = {}) => {
      const cur = state.read();
      cur.items[us] = { ...(cur.items[us] || item), status: 'failed', error, finishedAt: now(), ...extra };
      state.write(cur);
      writeDoneMarker(docsDir, us, cur.items[us]);
      return { ok: false, error, result: cur.items[us] };
    };

    // 1) 门禁（可关）
    if (c.gateCheck) {
      const gate = await validatePregate(path.join(docsDir, us));
      if (!gate.ok) {
        try {
          const f = path.join(docsDir, us, 'doc-gate-failed.json');
          fs.writeFileSync(f, JSON.stringify({ us, reason: gate.reason || 'gate_failed', checkedAt: new Date(now()).toISOString() }, null, 2));
          await runGitRaw(['-C', docsDir, 'add', '--', `${us}/doc-gate-failed.json`], { timeout: 15000 });
          await runGitRaw(['-C', docsDir, 'commit', '-m', `chore(doc-gate): ${us} generation failed`, '--', `${us}/doc-gate-failed.json`], { timeout: 30000 });
        } catch { /* best-effort */ }
        return fail(`doc-gate:${gate.reason || 'gate_failed'}`, { gateBlocked: true });
      }
    }

    // 2) 作者 → 分支用户
    const author = await docAuthorOf(docsDir, us);
    const c2 = state.read();
    c2.items[us] = { ...(c2.items[us] || item), docAuthor: author.name || null };
    state.write(c2);
    const branchUser = String(c.resolveBranchUser ?? '').trim();

    // 3) 基准分支
    const prep = await git.prepareWorkOnBase(codeDir, { base });
    if (prep.error) return fail(prep.error);

    // 4) AI 三步
    const ctxText = `本次方案：${us}\n文档仓：${docsDir}\n代码仓：${codeDir}`;
    const script = path.join(appDir, 'server', 'run-workflow-steps.mjs');
    const spec = {
      bin: process.execPath,
      args: [
        script, `--dir=${workflowsDir}`, '--workflow=300_代码生成工作流', '--until=提交代码',
        `--us=${us}`, `--docs-dir=${docsDir}`, `--code-dir=${codeDir}`, `--context=${ctxText}`,
        ...(c.agent ? [`--agent=${c.agent}`] : []),
      ],
      cwd: codeDir,
    };
    const ai = await runner.run({ runId: job.jobId, spec, logPath, timeoutMs: remaining() });
    if (ai.spawnError || ai.timedOut || ai.exitCode !== 0) {
      return fail(ai.timedOut ? 'timeout' : 'ai-failed');
    }

    // 5) 确定性收尾
    const committed = await git.commitAll(codeDir, commitMessageFor(us));
    if (committed.error) return fail(committed.error);
    const user = branchUser || (await git.getGitUserName?.(codeDir)) || '';
    if (!user) return fail('missing-user-name');
    const pushed = await git.pushToUserBranch(codeDir, prep.workBranch, user);
    if (pushed.error) return fail(pushed.error);
    const branch = pushed.target;
    const m = await merge({ codeDir, branch, us, base, autoMerge: c.autoMerge !== false, logger });
    let mergeStatus = null;
    let statusOk = true;
    if (m.ok) mergeStatus = m.merged ? 'merged' : 'opened';
    else if (c.autoMerge !== false) { statusOk = false; }
    else { mergeStatus = 'opened'; }

    const fin = state.read();
    const done = {
      ...(fin.items[us] || item),
      status: statusOk ? 'success' : 'failed',
      commit: committed.commit || null,
      branch,
      prUrl: m.url || null,
      mergeStatus,
      mergeProvider: m.provider || null,
      error: statusOk ? null : (m.error || 'merge-failed'),
      finishedAt: now(),
    };
    fin.items[us] = done;
    state.write(fin);
    writeDoneMarker(docsDir, us, done);
    return statusOk
      ? { ok: true, result: { commit: done.commit, branch, prUrl: done.prUrl, mergeStatus } }
      : { ok: false, error: done.error, result: done };
  };
}
```

> 说明：`resolveBranchUser` 由装配方注入到 `task.codegen.resolveBranchUser` 不合适（函数不可序列化）。改为 `createCodegenExecutor({ resolveBranchUser })` 工厂参数。见下修正：

把 Step 3 里 `const branchUser = String(c.resolveBranchUser ?? '').trim();` 改为使用工厂参数：

```js
// 工厂签名加入 resolveBranchUser = () => ''
export function createCodegenExecutor({
  appDir, workflowsDir, stateFor, logger = console, resolveBranchUser = () => '',
  git = defaultGit, merge = mergeUsBranch, validatePregate = defaultValidatePregate,
  docAuthorOf = defaultDocAuthorOf, now = Date.now,
} = {}) {
```

```js
    const branchUser = String(resolveBranchUser(author.name, author.email) || author.name || '').trim();
```

并同步在测试的工厂参数里已有 `resolveBranchUser: () => 'zhangsan'`，无需改测试。

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/workflow-pipeline-executor.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add server/workflow-pipeline/executor.js server/test/workflow-pipeline-executor.test.js
git commit -m "feat(workflow-pipeline): 单 US 执行器"
```

---

## Task 7: mount.js（/api/pipeline/* 路由）

**Files:**
- Create: `server/workflow-pipeline/mount.js`
- Test: `server/test/workflow-pipeline-mount.test.js`

- [ ] **Step 1: 写失败测试（纯 handler + 假 res）**

```js
// server/test/workflow-pipeline-mount.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowPipelineMount } from '../workflow-pipeline/mount.js';
import { createStateStore } from '../workflow-pipeline/state.js';

function fakeRes() {
  const r = { code: 0, body: null };
  r.writeHead = (c) => { r.code = c; };
  r.end = (s) => { r.body = s ? JSON.parse(s) : null; };
  return r;
}
function req(method, url, body) {
  const chunks = body ? [Buffer.from(JSON.stringify(body))] : [];
  return { method, url, on: (ev, cb) => { if (ev === 'data') chunks.forEach(cb); if (ev === 'end') cb(); }, destroy() {} };
}

test('GET /api/pipeline/state 返回 state；POST /api/pipeline/run 入队并写 offset', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const state = createStateStore({ file: path.join(dir, 'state-repo_a.json') });
  state.write({ solutionDir: dir, baseline: [], revs: {}, items: { US1: { status: 'pending' } } });
  let enqueued = null;
  const scheduler = {
    store: { getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}), logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'), runDirFor: () => dir, reportPath: () => '', reportFileFor: () => 'r.md' },
    queue: { enqueueTask: async (task) => { enqueued = task; return { job: { jobId: 'j_1' } }; }, listJobs: async () => [] },
    engine: { refreshAll() {}, manualRun: async () => {} },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir: dir, resolveBranchUser: () => 'u' });
  const res = fakeRes();
  await mount(req('GET', '/api/pipeline/state'), res);
  assert.equal(res.code, 200);
  assert.ok(res.body.items.US1);
  const res2 = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us: 'US1', head: '' }), res2);
  assert.equal(res2.code, 200);
  assert.equal(enqueued.type, 'codegen');
  assert.equal(enqueued.codegen.us, 'US1');
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/workflow-pipeline-mount.test.js"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 写实现**

```js
// server/workflow-pipeline/mount.js
import fs from 'node:fs';
import path from 'node:path';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';
import { readEffectiveTemplate as _unusedTemplate } from '../pipeline/us-prompt.js';
```
> 不要引用已删除的 `us-prompt`；上面的 import 去掉，mount 不再提供 prompt 端点。最终文件：

```js
// server/workflow-pipeline/mount.js
import fs from 'node:fs';
import path from 'node:path';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';
import { detectDocDefaults } from '../pipeline/doc-defaults.js';
import { fetchCodeRepo } from '../pipeline/code-repo-fetch.js';
import { ensureDocsAgents, docsRepoRootOf } from '../docs-agents.js';
import { readOffset, writeOffset, commitOffset, docHead } from './detect.js';
import { resetBaseline, markInterrupted } from './state.js';
import { t } from '../i18n.js';

const LOG_FILES = new Set(['ai.log', 'test.log', 'build.log', 'package.log']);

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let total = 0;
    req.on('data', (c) => { total += c.length; if (total > limit) { reject(new Error('body too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function checkTaskId(id) { return 'wpc_' + String(id || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40); }

export function createWorkflowPipelineMount({ dir, registry = createPipelineRegistry({ dir }), scheduler, stateFor, workflowsDir, resolveBranchUser = () => '', logger = console }) {
  const dataDir = dir;
  const activeId = () => registry.read().activeId;
  const config = { read: () => registry.configStore(activeId()).read(), write: (c) => registry.configStore(activeId()).write(c) };
  const activeEntry = () => registry.active() || {};

  function ensureCodegenTask(id, c) {
    const store = scheduler.store;
    const tid = checkTaskId(id);
    const input = {
      name: t('pipeline.codegen_task_name', { id }),
      enabled: true, once: true, type: 'codegen',
      codegen: {
        id, us: c.us, docsDir: c.docsDir, codeDir: c.codeDir,
        base: c.base || 'master', autoMerge: c.autoMerge !== false, gateCheck: !!c.gateCheck, agent: c.agent || '',
      },
      schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
      uniqueKey: c.uniqueKey,
      maxRunMilliSecond: 60 * 60 * 1000,
    };
    if (store.getTask(tid)) store.updateTask(tid, input);
    else store.ensureTask(tid, input);
    return store.getTask(tid) || { ...input, id: tid };
  }

  async function enqueueRun({ id, us, head, baseline }) {
    const entry = registry.get(id) || {};
    const docsDir = String(entry.solutionDir || '').trim();
    const codeDir = String(entry.codeDir || '').trim();
    const cfg = registry.configStore(id).read();
    if (baseline) {
      if (docsDir && head) { writeOffset(docsDir, head); await commitOffset(docsDir, { message: `chore(monitor): baseline ${String(head).slice(0, 7)}` }).catch(() => {}); }
      return { ok: true, baseline: true };
    }
    if (!us || !docsDir || !codeDir) return { error: 'bad-args' };
    const task = ensureCodegenTask(id, { us, docsDir, codeDir, base: cfg.baseBranch, autoMerge: cfg.autoMerge, gateCheck: cfg.gateCheck, agent: cfg.agent, uniqueKey: `${docsDir}#${us}` });
    const enq = await scheduler.queue.enqueueTask(task, { trigger: 'pipeline' });
    if (head && docsDir) { writeOffset(docsDir, head); await commitOffset(docsDir, { message: `chore(monitor): offset ${String(head).slice(0, 7)}` }).catch(() => {}); }
    return { ok: true, job: enq && enq.job ? enq.job.jobId : null };
  }

  async function mount(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/pipeline/defaults' && req.method === 'GET') {
        const root = String(url.searchParams.get('root') || '').trim();
        if (!root) return sendJson(res, 400, { error: 'bad-root' });
        const create = url.searchParams.get('create') === '1';
        const r = detectDocDefaults(root, { create });
        if (create && !r.error) r.agents = ensureDocsAgents(docsRepoRootOf(root));
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/code-repo/fetch' && req.method === 'POST') {
        const body = await readBody(req);
        const base = String(body?.base || '').trim();
        if (!base) return sendJson(res, 400, { error: 'bad-base' });
        const r = await fetchCodeRepo(base, { url: body?.url, layout: body?.layout, logger });
        return sendJson(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/pipeline/config' && req.method === 'GET') return sendJson(res, 200, config.read());
      if (p === '/api/pipeline/config' && req.method === 'POST') {
        const body = await readBody(req);
        if (body && (body.name !== undefined || body.solutionDir !== undefined || body.codeDir !== undefined)) {
          registry.update(activeId(), { name: body.name, solutionDir: body.solutionDir, codeDir: body.codeDir });
        }
        const before = config.read();
        const next = config.write({ ...before, ...body });
        if (!before.autoDev && next.autoDev) {
          const s = stateFor(activeId());
          const entry = registry.get(activeId()) || {};
          if (entry.solutionDir) s.write(resetBaseline(entry.solutionDir, []));
        }
        return sendJson(res, 200, next);
      }
      if (p === '/api/pipeline/run' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || activeId());
        const r = await enqueueRun({ id, us: String(body?.us || ''), head: String(body?.head || ''), baseline: body?.baseline === true });
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/state' && req.method === 'GET') {
        const id = activeId();
        const s = stateFor(id).read();
        markInterrupted(s);
        return sendJson(res, 200, { solutionDir: s.solutionDir, items: s.items, baseline: s.baseline, revs: s.revs, lastScanAt: s.lastScanAt || 0 });
      }
      if (p === '/api/pipeline/watch' && req.method === 'GET') {
        const cfg = config.read();
        const s = stateFor(activeId()).read();
        const pending = Object.values(s.items || {}).filter((x) => x.status === 'pending').length;
        return sendJson(res, 200, { running: !!(cfg.watch && cfg.autoDev), pending, lastScanAt: s.lastScanAt || 0, solutionDir: s.solutionDir || '', error: null });
      }
      if (p === '/api/pipeline/watch' && req.method === 'POST') {
        const body = await readBody(req);
        const cfg = config.read();
        const next = config.write({ ...cfg, watch: body?.enabled !== false, ...(body?.enabled !== false ? { autoDev: true } : {}) });
        return sendJson(res, 200, { running: !!(next.watch && next.autoDev), ...config.read() });
      }
      if (p === '/api/pipeline/retry' && req.method === 'POST') {
        const body = await readBody(req);
        const us = String(body?.us || '');
        const s = stateFor(activeId()).read();
        if (!s.items[us]) return sendJson(res, 404, { error: 'not-found' });
        s.items[us].status = 'pending'; s.items[us].error = null;
        stateFor(activeId()).write(s);
        const entry = registry.get(activeId()) || {};
        const r = await enqueueRun({ id: activeId(), us, head: s.lastScanHead || '' });
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/logs' && req.method === 'GET') {
        const jobId = String(url.searchParams.get('jobId') || '');
        const file = String(url.searchParams.get('file') || '');
        if (!/^j_[A-Za-z0-9]+$/.test(jobId) || !LOG_FILES.has(file)) return sendJson(res, 400, { error: 'bad-args' });
        const store = scheduler.store;
        const src = store.logPath(store.logFileFor(checkTaskId(activeId()), jobId));
        if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'not-found' });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(src, 'utf8'));
      }
      if (p === '/api/pipeline/pipelines' && req.method === 'GET') {
        const data = registry.read();
        const pipelines = data.pipelines.map((x) => ({ ...x, config: registry.configStore(x.id).read() }));
        return sendJson(res, 200, { activeId: data.activeId, pipelines });
      }
      if (p === '/api/pipeline/pipelines' && req.method === 'POST') {
        const body = await readBody(req);
        if (body?.solutionDir !== undefined && registry.findByDir(body.solutionDir, null)) return sendJson(res, 409, { error: 'duplicate-dir' });
        const entry = registry.add({ name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...registry.read() });
      }
      if (p === '/api/pipeline/pipelines/update' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '');
        if (body?.solutionDir !== undefined && registry.findByDir(body.solutionDir, id)) return sendJson(res, 409, { error: 'duplicate-dir' });
        const entry = registry.update(id, { name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir });
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...registry.read() });
      }
      if (p === '/api/pipeline/pipelines/remove' && req.method === 'POST') {
        const body = await readBody(req);
        const r = registry.remove(String(body?.id || ''));
        if (!r.ok) return sendJson(res, (r.error === 'last-one' || r.error === 'default-protected') ? 400 : 404, r);
        return sendJson(res, 200, { ok: true, ...registry.read() });
      }
      if (p === '/api/pipeline/active' && req.method === 'POST') {
        const body = await readBody(req);
        const id = registry.setActive(String(body?.id || ''));
        if (!id) return sendJson(res, 404, { error: 'not-found' });
        if (body?.enabled === true) registry.configStore(id).write({ ...registry.configStore(id).read(), autoDev: true, watch: true });
        return sendJson(res, 200, { activeId: id, ...registry.read() });
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.error?.('workflow-pipeline http', e);
      return sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
    }
  }

  mount.enqueueRun = enqueueRun;
  mount.ensureCodegenTask = ensureCodegenTask;
  return mount;
}
```

> 注：`readEffectiveTemplate`/prompt 端点不再存在（Task 13 移除 UI）。`dir` 仅作 dataDir 占位，stateFor 由装配方提供。

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/workflow-pipeline-mount.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add server/workflow-pipeline/mount.js server/test/workflow-pipeline-mount.test.js
git commit -m "feat(workflow-pipeline): /api/pipeline 路由实现"
```

---

## Task 8: pipeline-store 去掉 us-state 依赖

**Files:**
- Modify: `server/pipeline/pipeline-store.js:5,36-41,145`
- Test: `server/test/pipeline-store.test.js`（若已存在则复用；否则新增最小断言）

- [ ] **Step 1: 写失败测试**

```js
// server/test/pipeline-store.test.js（新增/补充）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';

test('registry 增删查 + configStore（不再依赖 us-state）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const reg = createPipelineRegistry({ dir, logger: { warn() {} } });
  const e = reg.add({ name: 'A', solutionDir: 'D:/d', codeDir: 'D:/c' });
  assert.equal(reg.get(e.id).name, 'A');
  assert.equal(reg.stateStore, undefined); // 已移除
  reg.configStore(e.id).write({ autoDev: true, autoMerge: false });
  assert.equal(reg.configStore(e.id).read().autoDev, true);
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/pipeline-store.test.js"`
Expected: FAIL（`stateStore` 仍存在 / 依赖 us-state）

- [ ] **Step 3: 修改 pipeline-store.js**

- 删除第 5 行 `import { createUsStateStore } from './us-state.js';`
- 删除 `stateStores` 与 `stateStore` 函数（约 29、36-41 行）
- `storePaths` 中保留 config，可保留 state 路径字段（不再使用）或删除 `state`（保留更省事，不影响）
- 返回对象去掉 `stateStore`（约 145 行）

最终返回：

```js
  return { read, write, list, get, findByDir, active, add, update, remove, setActive, configStore };
```

- [ ] **Step 4: 跑测试看通过**

Run: `node --test "server/test/pipeline-store.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add server/pipeline/pipeline-store.js server/test/pipeline-store.test.js
git commit -m "refactor(pipeline-store): 取消 us-state 依赖"
```

---

## Task 9: workflow-timer-sync 生成 shell/noAi 检查任务

**Files:**
- Modify: `server/workflow-timer-sync.js`
- Modify: `server/workflow-timer.js`（暴露 bundled 脚本信息）
- Test: `server/test/workflow-timer-sync.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/workflow-timer-sync.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncTimerWorkflowTasks } from '../workflow-timer-sync.js';

test('带 bundled .js 的 Every 工作流 → shell,noAi 任务', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-'));
  const wf = path.join(root, '200_检查【Every：15s】');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, '100_检查.md'), 'check');
  fs.writeFileSync(path.join(wf, '100_检查.js'), 'console.log(1)');
  const created = {};
  const store = {
    getTask: () => null,
    ensureTask: (id, input) => { created[id] = input; return {}; },
    updateTask: () => {},
  };
  syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  const t = Object.values(created)[0];
  assert.equal(t.type, 'shell');
  assert.equal(t.noAi, true);
  assert.match(t.command, /100_检查\.js/);
});
```

- [ ] **Step 2: 跑测试看失败**

Run: `node --test "server/test/workflow-timer-sync.test.js"`
Expected: FAIL（仍是 ai 类型）

- [ ] **Step 3: 修改 workflow-timer.js 暴露脚本**

`readWorkflowsDir` 已把随附脚本路径拼进提示词文本（`> - <path>`）。在 `readTimerWorkflows` 里附加 `bundledScripts`：

```js
// server/workflow-timer.js：在 readTimerWorkflows 的 map 回调里补充脚本列表
import fs from 'node:fs';
import path from 'node:path';
// …
export function readTimerWorkflows(dir, logger = null, { markedOnly = false } = {}) {
  const list = readWorkflowsDir(dir, logger).map((w) => {
    const label = w.label || w.id || '';
    const { traceId, timerAt } = parseTitleMarkers(label);
    const scripts = [];
    try {
      const wfDir = path.join(dir, w.id);
      for (const f of fs.readdirSync(wfDir)) {
        if (!/\.md$/i.test(f) && /\.(js|mjs|cjs)$/i.test(f)) scripts.push(path.join(wfDir, f));
      }
    } catch { /* ignore */ }
    return { ...w, traceId, timerAt, bundledScripts: scripts, interval: parseEvery(label), daily: parseDaily(label), weekly: parseWeekly(label), monthly: parseMonthly(label) };
  });
  return markedOnly ? list.filter((w) => w.timerAt != null || w.interval || w.daily || w.weekly || w.monthly) : list;
}
```

- [ ] **Step 4: 修改 workflow-timer-sync.js 生成 shell/noAi**

在 `for (const wf of list)` 循环内、`timerWorkflowToTask` 之前插入分支：

```js
    // 带随附脚本的周期检查工作流：直接跑脚本（不喂 AI），命令用 node <脚本>。
    const script = Array.isArray(wf.bundledScripts) && wf.bundledScripts[0];
    if (script && (wf.interval || wf.daily || wf.weekly || wf.monthly)) {
      const id = timerWorkflowTaskId(wf);
      const schedule = wf.interval
        ? { mode: 'interval', interval: { every: wf.interval.every, unit: wf.interval.unit } }
        : { mode: 'daily', daily: { at: (wf.daily || wf.weekly || wf.monthly).at, weekdays: (wf.weekly && wf.weekly.weekdays) || [] } };
      const input = {
        name: wf.label || wf.id || 'timer check',
        enabled: true, type: 'shell', noAi: true,
        command: `"${process.execPath}" "${script}"`,
        schedule, uniqueKey: 'wftimer:' + wf.id,
      };
      const existing = store.getTask(id);
      if (!existing) { const r = store.ensureTask(id, input); if (r && !r.error) created += 1; else logger?.warn?.('timer check task create failed', r?.error || 'unknown'); }
      else { store.updateTask(id, { name: input.name, type: 'shell', noAi: true, command: input.command, schedule: input.schedule, uniqueKey: input.uniqueKey }); updated += 1; }
      continue;
    }
```

- [ ] **Step 5: 跑测试看通过**

Run: `node --test "server/test/workflow-timer-sync.test.js" "server/test/workflow-timer.test.js"`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add server/workflow-timer.js server/workflow-timer-sync.js server/test/workflow-timer-sync.test.js
git commit -m "feat(workflow-timer): 带脚本的检查工作流生成 shell/noAi 任务"
```

---

## Task 10: 重写检测脚本 100_检查并加任务.js

**Files:**
- Modify: `.opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.js`
- Modify: `.opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.md`（说明改为纯脚本检测）

- [ ] **Step 1: 写脚本（无单测，靠 Task 14 端到端验证）**

```js
// .opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.js
// 检测 Git offset → 逐仓逐 US 调 /api/pipeline/run 入队 codegen 作业。纯脚本，不经过 AI。
(function () {
  var { execFileSync } = require('node:child_process');
  var fs = require('node:fs');
  var path = require('node:path');
  function arg(k, d) {
    var a = process.argv.find(function (x) { return x.indexOf('--' + k + '=') === 0; });
    return a ? a.slice(k.length + 3) : d;
  }
  var port = arg('port') || process.env.DEVFLOW_PORT || defaultPort();
  var base = 'http://127.0.0.1:' + port;
  function defaultPort() {
    try { return fs.readFileSync(path.join(appDir(), 'data', 'port.txt'), 'utf8').trim() || '22222'; } catch (e) { return '22222'; }
  }
  function appDir() { return path.resolve(__dirname, '..', '..', '..'); }
  function git(dir, a) { return execFileSync('git', ['-C', dir].concat(a), { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
  var US_RE = /^US\d{6}-(?:\d{8}|\d{4})-/i;
  var F_RE = /^F\d{4}-/i;
  function usRef(line) {
    var segs = String(line || '').replace(/\\/g, '/').split('/').filter(Boolean);
    if (!segs.length) return '';
    if (US_RE.test(segs[0])) return segs[0];
    if (F_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) return segs[0] + '/' + segs[1];
    return '';
  }
  function readOffset(dir) {
    try { var t = fs.readFileSync(path.join(dir, '.devflow-offset'), 'utf8').trim(); if (t) return t.split(/\s+/)[0]; } catch (e) {}
    try { return JSON.parse(fs.readFileSync(path.join(dir, '.devflow-monitor.json'), 'utf8')).lastCommit || ''; } catch (e) { return ''; }
  }
  function changedUs(dir, baseCommit) {
    if (!baseCommit) return null;
    var out;
    try { out = git(dir, ['-c', 'core.quotepath=false', 'log', '--reverse', '--relative', '--name-only', '--pretty=format:__C__', baseCommit + '..HEAD', '--', '.']); }
    catch (e) { return null; }
    var seen = {}, list = [];
    out.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line || line === '__C__') return;
      if (/(^|\/)(void\.done|doc-gate-failed\.json)$/i.test(line)) return;
      var ref = usRef(line);
      if (!ref || seen[ref]) return;
      try { if (!fs.statSync(path.join(dir, ref)).isDirectory()) return; } catch (e) { return; }
      seen[ref] = 1; list.push(ref);
    });
    return list;
  }
  function post(p, body) {
    return fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  fetch(base + '/api/pipeline/pipelines').then(function (r) { return r.json(); }).then(function (d) {
    var list = (d && d.pipelines) || [];
    return Promise.all(list.map(function (p) {
      var cfg = p.config || {};
      if (!cfg.watch || !cfg.autoDev) return null;
      var docsDir = String(p.solutionDir || '').trim();
      if (!docsDir) return null;
      try { git(docsDir, ['pull', '--ff-only']); } catch (e) {}
      var head = '';
      try { head = git(docsDir, ['rev-parse', 'HEAD']); } catch (e) { head = ''; }
      var baseCommit = readOffset(docsDir);
      if (!baseCommit) return post('/api/pipeline/run', { id: p.id, baseline: true, head: head });
      var list2 = changedUs(docsDir, baseCommit);
      if (list2 === null) return null;
      return list2.reduce(function (chain, us) {
        return chain.then(function () { return post('/api/pipeline/run', { id: p.id, us: us, head: head }); });
      }, Promise.resolve());
    }));
  }).then(function () { console.log(JSON.stringify({ ok: true })); })
    .catch(function (e) { console.error('E:', (e && e.message) || e); process.exit(1); });
})();
```

- [ ] **Step 2: 更新说明 `.md`**

把 `100_检查并加任务.md` 改为简述「脚本直接用 git 做 offset 检测并调 `/api/pipeline/run`，不经过 AI」，保留文件（无脚本同名匹配问题，因为同名脚本会被 `readWorkflowsDir` 以 `> - <path>` 追加；检测工作流走 shell/noAi 分支，故此 md 仅作说明）。

- [ ] **Step 3: 语法检查**

Run: `node --check ".opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.js"`
Expected: 无输出（通过）

- [ ] **Step 4: 提交**

```bash
git add ".opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.js" ".opencode/workflows_timer/200_开发工作流【Every：15s】/100_检查并加任务.md"
git commit -m "feat(workflows_timer): 检测脚本改为纯 git offset + run API"
```

---

## Task 11: server/index.js 装配新模块 + 删除旧执行引擎

**Files:**
- Modify: `server/index.js`
- Delete: 见下

- [ ] **Step 1: 修改 imports**

删除：
```js
import { createUsDev } from './pipeline/us-dev.js';
import { createPipelineMount } from './pipeline/pipeline-mount.js';
```
新增：
```js
import { createStateStore } from './workflow-pipeline/state.js';
import { createCodegenExecutor } from './workflow-pipeline/executor.js';
import { createWorkflowPipelineMount } from './workflow-pipeline/mount.js';
```

- [ ] **Step 2: 删除 usDevFor / usDevCache（约 543-565 行）**

保留 `pipelineRegistry`（`createPipelineRegistry`）。

- [ ] **Step 3: 构造 stateFor + executor + runCodegen（放在 pipelineRegistry 之后）**

```js
  const workflowPipelineDir = path.join(paths.dir, 'pipeline-wt');
  const wpStateFor = (id) => createStateStore({ file: path.join(workflowPipelineDir, `state-${String(id || 'default').replace(/[^A-Za-z0-9_]/g, '_')}.json`), logger: log });
  const resolveBranchUser = (name, email) => {
    const n = String(name || '').trim();
    const local = String(email || '').trim().split('@')[0];
    const key = (s) => String(s || '').trim().toLowerCase();
    let members = [];
    try { members = collabDb.listMembers(); } catch { members = []; }
    const byEmp = members.find((m) => m.employeeId && (key(m.employeeId) === key(n) || (local && key(m.employeeId) === key(local))));
    if (byEmp) return String(byEmp.employeeId);
    const byName = members.find((m) => m.username && (key(m.username) === key(n) || (local && key(m.username) === key(local))));
    if (byName && byName.employeeId) return String(byName.employeeId);
    return n || local;
  };
  const runCodegen = createCodegenExecutor({
    appDir: path.join(__dirname, '..'),
    workflowsDir: paths.workflowsDir,
    stateFor: wpStateFor,
    resolveBranchUser,
    logger: log,
  });
```

> 若 `paths.workflowsDir` 名称不同，用 `paths` 里实际的工作流目录字段（现有 `createWorkflowStore({ dir: ... })` 使用的路径）。

- [ ] **Step 4: 给 createScheduler 传 runCodegen**

在 `createScheduler({...})` 参数里，`runUsDev` 那行替换/追加：

```js
    runCodegen,
```

并把 `runUsDev: async (ctx) => {...}` 整段删除（约 975-1024 行：`usDevFor` 遍历逻辑）。

> 说明：`auto_docs_update` 任务（`type: 'docs'`）保留做「拉取文档仓」；consumer 的 docs 分支在没有 `runUsDev` 时只拉取，符合预期。

- [ ] **Step 5: 用 workflow-pipeline mount 替换 pipelineMount**

```js
  const pipelineMount = createWorkflowPipelineMount({
    dir: path.join(paths.dir, 'pipeline-wt'),
    registry: pipelineRegistry,
    scheduler,
    stateFor: wpStateFor,
    workflowsDir: paths.workflowsDir,
    resolveBranchUser,
    logger: log,
  });
```

后续 `pipelineMount.syncWatch` 若被引用，删除对应调用（原 `pipelineMount.syncWatch()`）。全文检索 `pipelineMount`、`usDevFor`、`createPipelineMount` 清除残留。

- [ ] **Step 6: 删除旧文件**

```bash
git rm server/pipeline/us-dev.js server/pipeline/us-prompt.js server/pipeline/us-state.js \
  server/pipeline/us-runner.js server/pipeline/us-doc-git.js server/pipeline/us-monitor-state.js \
  server/pipeline/solution-watch.js server/pipeline/pipeline-mount.js \
  server/pipeline/us-commands.js server/pipeline/us-exec.js
```

同时删除对应单测：`server/test/us-dev*.test.js`、`us-prompt.test.js`、`us-runner.test.js`、`us-commands.test.js`、`us-exec.test.js`、`us-doc-git.test.js`、`us-monitor-*.test.js`、`us-detect-state.test.js`（其 us-detect 部分迁到 Task 1 覆盖）、`solution-watch.test.js`、`pipeline-mount.test.js`。

- [ ] **Step 7: 启动冒烟 + 全量测试**

Run: `node --check server/index.js`；`npm.cmd test`
Expected: 通过（无 `ERR_MODULE_NOT_FOUND`）

- [ ] **Step 8: 提交**

```bash
git add -A server/index.js server/pipeline server/test
git commit -m "refactor(pipeline): 装配 workflow-pipeline，删除旧 us-dev 执行引擎"
```

---

## Task 12: 前端去掉提示词模板，保留其余

**Files:**
- Modify: `web/src/pipeline.ts`
- Modify: `web/src/components/CodeStats.vue`
- Modify: `shared/i18n/zh-CN.js`、`shared/i18n/en.js`

- [ ] **Step 1: pipeline.ts 删除 prompt 接口**

删除 `PipelinePrompt`、`loadPipelinePrompt`、`savePipelinePrompt`、`resetPipelinePrompt`。

- [ ] **Step 2: CodeStats.vue 删除 prompt 相关**

- 第 9 行 import 去掉 `loadPipelinePrompt, savePipelinePrompt, resetPipelinePrompt`
- 删除 `promptText/promptIsDefault/promptBusy/promptHint`（约 80-83 行）、`loadPrompt/savePrompt/resetPrompt` 函数（约 210-245 行）
- 删除模板 `promptbox` 整块（约 729-740 行）与对应样式（约 850-856 行）
- 组件挂载时若调用 `loadPrompt()`，删除该调用

- [ ] **Step 3: i18n 增删**

删除键：`pipeline.prompt_title/prompt_default/prompt_custom/prompt_hint/prompt_save/prompt_reset/prompt_saved/prompt_reset_done/prompt_failed`（若其它地方不再引用，`git grep` 确认）。
新增键（中英成对）：
```js
// shared/i18n/zh-CN.js
'pipeline.codegen_task_name': '代码生成：{id}',
```
```js
// shared/i18n/en.js
'pipeline.codegen_task_name': 'Codegen: {id}',
```

- [ ] **Step 4: 类型检查 + i18n**

Run: `npm.cmd run typecheck`；`npm.cmd run check:i18n`
Expected: 通过

- [ ] **Step 5: 提交**

```bash
git add web/src/pipeline.ts web/src/components/CodeStats.vue shared/i18n
git commit -m "refactor(pipeline): 移除提示词模板编辑（300 工作流自带提示词）"
```

---

## Task 13: 打包自检

**Files:**
- Read: `scripts/build.js`、`scripts/build-mac.js`（确认已带 `.opencode/workflows_timer` 与 `server/run-workflow-steps.mjs`）

- [ ] **Step 1: 确认打包清单**

Run: `git grep -n "workflows_timer\|run-workflow-steps" -- scripts/build.js scripts/build-mac.js`
Expected: 两文件都命中（若缺失，补 `.opencode/workflows_timer` 目录与 `.mjs` 复制规则，风格仿照现有 `workflows` 复制）。

- [ ] **Step 2: 无代码改动则跳过提交**

---

## Task 14: 端到端验证（本地 dev）

- [ ] **Step 1: 起后端（异步）**

```powershell
Start-Process -FilePath "npm.cmd" -ArgumentList "run","dev:server" -RedirectStandardOutput "logs\dev-server.log" -RedirectStandardError "logs\dev-server.err.log" -WindowStyle Hidden
```

- [ ] **Step 2: 验证 200 检查任务为 shell/noAi**

调用 `GET http://127.0.0.1:33333/api/scheduler/tasks`，找到 name 含「开发工作流」的检查任务：`type=shell`、`noAi=true`、`schedule.interval.every=15`（启动时 `workflow-timer-sync` 已同步）。

- [ ] **Step 3: 验证检测→入队**

把某仓 `config.watch=true`、`autoDev=true`，在文档仓新增一个 US 目录并提交；等 ~15s，`GET /api/pipeline/state` 出现该 US，`GET /api/scheduler/jobs` 出现 `codegen` 作业（type 字段查看 task）。

- [ ] **Step 4: 验证失败隔离**

让 AI 步骤失败（如代码仓不可写），确认作业失败、state 标记 failed、offset 不回滚、UI「重试」可再入队。

- [ ] **Step 5: 关闭服务**

```powershell
Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "*node-v24*" } | Stop-Process -Force
```

> 仅本地验证，不提交；如需保留日志在 `logs\`。

---

## Task 15: 全量校验 + 收尾提交

- [ ] **Step 1: 全量测试**

Run: `npm.cmd test`
Expected: 全绿

- [ ] **Step 2: 类型检查**

Run: `npm.cmd run typecheck`
Expected: 通过

- [ ] **Step 3: i18n 检查**

Run: `npm.cmd run check:i18n`
Expected: 通过

- [ ] **Step 4: 敏感信息扫描（提交前强制）**

```bash
git grep -n -I -E "https?://[^/]+:[^/]+@|ghp_|github_pat_|glpat_|-----BEGIN [A-Z ]*PRIVATE KEY-----"
git grep -n -I -i -E "passwd|password|passphrase|secret|api[_-]?key|token" -- server/workflow-pipeline
git ls-files env
```
Expected: 第一条为空；第二条命中需人工确认非真实值；`git ls-files env` 为空。

- [ ] **Step 5: 检查工作区只含预期改动**

Run: `git status --short`
Expected: 仅本计划涉及文件；无临时文件。

---

## Self-Review（计划自查）

- **Spec 覆盖**：检测（Task 1/10）、状态（Task 2）、执行（Task 6）、触发（Task 9/10）、加任务 API（Task 7）、队列执行器（Task 4/5）、UI 契约（Task 7/12）、删除引擎（Task 11）、i18n/迁移/打包（Task 12/13）、测试（各 Task + 14/15）。均覆盖。
- **无占位符**：所有代码步骤含完整代码或精确行号/命令。
- **类型一致**：`codegen` 任务字段（`us/docsDir/codeDir/base/autoMerge/gateCheck/agent`）在 store/consumer/executor/mount 一致；`stateFor(id)` 返回 `{read,write}` 一致；`runCodegen({task,job,runner,logPath,remaining})` 在 consumer 与 executor 一致。
- **已知取舍**：Task 3 测试改为对 `buildSteps` 纯函数断言（避免真实 agent 调用）。
