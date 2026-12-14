# 每方案独立子工作流（workflows_timer_subtask）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 检测到方案变更并入队 codegen 时，为该任务生成一份独立子工作流（复制 `300_代码生成工作流` 全部内容 + 生成的路径提示词，放到 `workflows_timer_subtask/`），executor 用该子工作流执行，30 天后自动清理。

**Architecture:** 新增 `server/workflow-pipeline/subtask.js` 负责建快照与清理；`mount.enqueueRun` 在建 codegen 任务前调用它，并把 `subtaskDir` 写进 `codegen` 任务（随队列 job 快照下发）；`executor.js` 优先用 `codegen.subtaskDir` 调 `run-workflow-steps.mjs`，无则回退到全局 `300` + `--context`。

**Tech Stack:** Node ESM、node:test（`node --test`）、fs/path/crypto、现有 `run-workflow-steps.mjs`。

**约束（来自 AGENTS.md / spec）：** 不在代码里写死绝对路径；中文提示词文本不进被 i18n 扫描的 server 代码，`subtask.js` 加入 `check-i18n` 豁免（同 `executor.js`）；执行方式用 inline。

---

## 文件结构

- Create: `server/workflow-pipeline/subtask.js` — `safeUs` / `subtaskPrompt` / `createSubtaskWorkflow` / `pruneSubtasks`。
- Modify: `server/workflow-pipeline/mount.js` — 建快照、传 `subtaskDir`、清理。
- Modify: `server/workflow-pipeline/executor.js` — 用 `subtaskDir` 调 `run-workflow-steps.mjs`，回退逻辑。
- Modify: `scripts/check-i18n.js` — `SKIP_PATH` 增加 `subtask`。
- Create: `server/test/workflow-pipeline-subtask.test.js` — 快照/清理单测。
- Modify: `server/test/workflow-pipeline-mount.test.js` — 适配建快照（补 `300` 源目录、断言 `subtaskDir`）。
- Modify: `server/test/workflow-pipeline-executor.test.js` — 新增“用 subtaskDir”与“回退”两个用例。

参考（不改）：`server/workflow-store.js`（`readWorkflowsDir` 把直接子目录当工作流）、`server/run-workflow-steps.mjs`（`--dir/--workflow/--until/--context`）。

---

### Task 1: 子工作流模块 subtask.js + 单测

**Files:**
- Create: `server/workflow-pipeline/subtask.js`
- Test: `server/test/workflow-pipeline-subtask.test.js`
- Modify: `scripts/check-i18n.js:11`

- [ ] **Step 1: 写失败测试**

Create `server/test/workflow-pipeline-subtask.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSubtaskWorkflow, pruneSubtasks, safeUs } from '../workflow-pipeline/subtask.js';

function mkSource() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-src-'));
  const src = path.join(root, '300_代码生成工作流');
  fs.mkdirSync(src, { recursive: true });
  for (const name of ['100_读取需求与方案.md', '200_编码实现.md', '300_自验证.md', '400_提交代码.md', '500_Push分支.md', '600_创建合并.md']) {
    fs.writeFileSync(path.join(src, name), `# ${name}\n`);
  }
  return src;
}

test('createSubtaskWorkflow：复制全部步骤、替换 100 为任务提示词', () => {
  const src = mkSource();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-root-'));
  const docsDir = path.join(root, 'docs', 'version');
  const codeDir = path.join(root, 'code');
  const r = createSubtaskWorkflow({
    subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a',
    us: 'F0099-x/US999001-y', docsDir, codeDir, base: 'master',
    now: () => 1700000000000,
  });
  assert.ok(r.dir, r.error);
  const files = fs.readdirSync(r.dir).sort();
  assert.ok(files.includes('100_任务提示词.md'));
  assert.ok(!files.some((f) => f.startsWith('100_读取')));
  for (const name of ['200_编码实现.md', '300_自验证.md', '400_提交代码.md', '500_Push分支.md', '600_创建合并.md']) {
    assert.ok(files.includes(name), name);
  }
  const text = fs.readFileSync(path.join(r.dir, '100_任务提示词.md'), 'utf8');
  assert.match(text, /方案目录/);
  assert.ok(text.includes('F0099-x/US999001-y'));
  assert.ok(text.includes(docsDir.replace(/\\/g, '/')));
  assert.ok(text.includes(codeDir.replace(/\\/g, '/')));
  assert.match(r.workflowId, /^\d{8}_\d{6}_[0-9a-f]{6}$/);
});

test('safeUs：把 / 转成 _', () => {
  assert.equal(safeUs('F0001-a/US000002-b'), 'F0001-a_US000002-b');
});

test('pruneSubtasks：删除早于 maxAgeDays 的快照，保留新的', () => {
  const src = mkSource();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-prune-'));
  const oldR = createSubtaskWorkflow({ subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a', us: 'US000001-old', now: () => 1700000000000 });
  const newR = createSubtaskWorkflow({ subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a', us: 'US000002-new', now: () => 1800000000000 });
  const oldTime = new Date(1800000000000 - 31 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldR.dir, oldTime, oldTime);
  const res = pruneSubtasks({ subtaskRoot: root, maxAgeDays: 30, now: () => 1800000000000 });
  assert.equal(res.removed, 1);
  assert.ok(!fs.existsSync(oldR.dir));
  assert.ok(fs.existsSync(newR.dir));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/workflow-pipeline-subtask.test.js"`
Expected: FAIL（`Cannot find module '../workflow-pipeline/subtask.js'`）

- [ ] **Step 3: 实现 subtask.js**

Create `server/workflow-pipeline/subtask.js`:

```js
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// US 引用里的 /、\ 与 Windows 非法字符转成 _，避免多级目录 / 路径穿越。
export function safeUs(us) {
  return String(us || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '_')
    .slice(0, 120) || 'us';
}

function two(n) {
  return String(n).padStart(2, '0');
}

function stampOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

function hash6(repoId, us, at) {
  return crypto.createHash('sha1').update(`${repoId || ''}|${us || ''}|${at}`).digest('hex').slice(0, 6);
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

// 生成给 AI 的任务提示词（路径 + 指令；中文属工作流提示词数据，非 UI 文案）。
export function subtaskPrompt({ us, docsDir, codeDir, base }) {
  const slash = (p) => String(p || '').replace(/\\/g, '/');
  const usDir = slash(path.join(docsDir, us));
  return [
    '# 本次任务',
    '',
    '本次只处理下面这一个方案，禁止修改其它方案目录或无关代码。',
    '',
    `- 方案目录：${usDir}`,
    `- 文档仓：${slash(docsDir)}`,
    `- 代码仓：${slash(codeDir)}`,
    `- 基准分支：${base || 'master'}`,
    '',
    '请先阅读方案目录下的 方案设计.md、验收清单.md（及其引用的文件），理解需求后再按后续步骤执行。',
    '',
  ].join('\n');
}

// 复制 sourceWorkflowDir 全部文件到 <subtaskRoot>/<repoId>/<safeUs>/<stamp>_<hash>/，
// 删除复制来的 100_*.md，写入生成的 100_任务提示词.md。
export function createSubtaskWorkflow({ subtaskRoot, sourceWorkflowDir, repoId, us, docsDir, codeDir, base, now = Date.now } = {}) {
  if (!subtaskRoot || !sourceWorkflowDir || !us) return { error: 'bad-args' };
  if (!fs.existsSync(sourceWorkflowDir)) return { error: 'no-source' };
  const at = typeof now === 'function' ? now() : now;
  const workflowId = `${stampOf(at)}_${hash6(repoId, us, at)}`;
  const dir = path.join(subtaskRoot, safeUs(repoId || 'default'), safeUs(us), workflowId);
  try {
    copyTree(sourceWorkflowDir, dir);
    for (const name of fs.readdirSync(dir)) {
      if (/^100_.*\.md$/i.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
    fs.writeFileSync(path.join(dir, '100_任务提示词.md'), subtaskPrompt({ us, docsDir, codeDir, base }), 'utf8');
    return { dir, workflowId };
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { error: 'subtask-create-failed', message: String((e && e.message) || e) };
  }
}

function isSnapName(name) {
  return /^\d{8}_\d{6}_[0-9a-f]{6}$/i.test(name);
}

// 删除 <subtaskRoot>/<repo>/<us>/ 下 mtime 早于 maxAgeDays 的快照目录；尽量清空上层目录。
export function pruneSubtasks({ subtaskRoot, maxAgeDays = 30, now = Date.now } = {}) {
  if (!subtaskRoot || !fs.existsSync(subtaskRoot)) return { removed: 0 };
  const at = typeof now === 'function' ? now() : now;
  const cutoff = at - maxAgeDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  const dropIfEmpty = (d) => { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch { /* ignore */ } };
  for (const repo of fs.readdirSync(subtaskRoot, { withFileTypes: true })) {
    if (!repo.isDirectory()) continue;
    const repoDir = path.join(subtaskRoot, repo.name);
    for (const us of fs.readdirSync(repoDir, { withFileTypes: true })) {
      if (!us.isDirectory()) continue;
      const usDir = path.join(repoDir, us.name);
      for (const snap of fs.readdirSync(usDir, { withFileTypes: true })) {
        if (!snap.isDirectory() || !isSnapName(snap.name)) continue;
        const snapDir = path.join(usDir, snap.name);
        let mt = 0;
        try { mt = fs.statSync(snapDir).mtimeMs; } catch { continue; }
        if (mt < cutoff) {
          try { fs.rmSync(snapDir, { recursive: true, force: true }); removed += 1; } catch { /* ignore */ }
        }
      }
      dropIfEmpty(usDir);
    }
    dropIfEmpty(repoDir);
  }
  return { removed };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/workflow-pipeline-subtask.test.js"`
Expected: PASS（3 passed）

- [ ] **Step 5: i18n 豁免（prompt 文本非 UI 文案）**

Modify `scripts/check-i18n.js` line 11，把 `executor` 改为 `(?:executor|subtask)`：

```js
const SKIP_PATH = /[\\/]server[\\/](?:pipeline[\\/](?:us-runner|us-config)|workflow-guard|workflow-pipeline[\\/](?:executor|subtask))\.js$/;
```

- [ ] **Step 6: 跑 i18n 检查**

Run: `node scripts/check-i18n.js`
Expected: `check-i18n: 未发现中文命中`

- [ ] **Step 7: 提交**

```bash
git add server/workflow-pipeline/subtask.js server/test/workflow-pipeline-subtask.test.js scripts/check-i18n.js
git commit -m "feat(workflow-pipeline): add per-US subtask workflow snapshot + prune"
```

---

### Task 2: mount.enqueueRun 建快照并下发 subtaskDir

**Files:**
- Modify: `server/workflow-pipeline/mount.js`
- Test: `server/test/workflow-pipeline-mount.test.js`

- [ ] **Step 1: 先改测试（补 300 源目录 + 断言 subtaskDir）**

Modify `server/test/workflow-pipeline-mount.test.js`：在 `const dir = fs.mkdtempSync(...)` 之后、构造 scheduler 之前，创建源工作流目录，并把 `workflowsDir` 指向它：

```js
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  fs.writeFileSync(path.join(srcWf, '200_编码实现.md'), '# code\n');
```

把最后 `createWorkflowPipelineMount({ ... workflowsDir: dir, ... })` 里的 `workflowsDir: dir` 改为 `workflowsDir`（即 `workflowsDir: workflowsDir`），并在末尾断言：

```js
  assert.equal(res2.code, 200);
  assert.equal(enqueued.type, 'codegen');
  assert.equal(enqueued.codegen.us, 'US1');
  assert.ok(enqueued.codegen.subtaskDir, 'codegen.subtaskDir 应有值');
  assert.ok(fs.existsSync(path.join(enqueued.codegen.subtaskDir, '100_任务提示词.md')));
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/workflow-pipeline-mount.test.js"`
Expected: FAIL（`codegen.subtaskDir` 为 undefined / 快照不存在）

- [ ] **Step 3: 实现 mount 改动**

`server/workflow-pipeline/mount.js` 顶部 import 增加：

```js
import { createSubtaskWorkflow, pruneSubtasks } from './subtask.js';
```

`createWorkflowPipelineMount` 工厂内、`const config = {...}` 之后追加：

```js
  const subtaskRoot = workflowsDir ? path.join(path.dirname(workflowsDir), 'workflows_timer_subtask') : '';
  const sourceWorkflowDir = workflowsDir ? path.join(workflowsDir, '300_代码生成工作流') : '';
```

`ensureCodegenTask` 的 `input.codegen` 增加一行 `subtaskDir`：

```js
      codegen: {
        id, us: c.us, docsDir: c.docsDir, codeDir: c.codeDir,
        base: c.base || 'master', autoMerge: c.autoMerge !== false, gateCheck: !!c.gateCheck, agent: c.agent || '',
        subtaskDir: c.subtaskDir || '',
      },
```

`enqueueRun` 里，`if (!us || !docsDir || !codeDir) return { error: 'bad-args' };` 之后、`const task = ensureCodegenTask(...)` 之前插入建快照，并把结果传入任务；入队后清理：

```js
    const sub = createSubtaskWorkflow({
      subtaskRoot, sourceWorkflowDir, repoId: id, us, docsDir, codeDir, base: cfg.baseBranch || 'master',
    });
    if (sub.error) return { error: sub.error, message: sub.message };
    const task = ensureCodegenTask(id, {
      us, docsDir, codeDir,
      base: cfg.baseBranch, autoMerge: cfg.autoMerge, gateCheck: cfg.gateCheck, agent: cfg.agent,
      uniqueKey: `${docsDir}#${us}`,
      subtaskDir: sub.dir,
    });
    const enq = await scheduler.queue.enqueueTask(task, { trigger: 'pipeline' });
    if (head && docsDir) {
      writeOffset(docsDir, head);
      await commitOffset(docsDir, { message: `chore(monitor): offset ${String(head).slice(0, 7)}` }).catch(() => {});
    }
    try { pruneSubtasks({ subtaskRoot }); } catch (e) { logger?.warn?.('subtask prune failed', (e && e.message) || e); }
    return { ok: true, job: enq && enq.job ? enq.job.jobId : null, subtask: sub.workflowId };
```

> 注意：`baseline=true` 分支在 `if (!us ...)` 判定之前已 return，不会建快照。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/workflow-pipeline-mount.test.js"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add server/workflow-pipeline/mount.js server/test/workflow-pipeline-mount.test.js
git commit -m "feat(workflow-pipeline): create subtask workflow on enqueue"
```

---

### Task 3: executor 优先用 subtaskDir，回退全局 300

**Files:**
- Modify: `server/workflow-pipeline/executor.js:83-94`
- Test: `server/test/workflow-pipeline-executor.test.js`

- [ ] **Step 1: 新增两个失败测试**

在 `server/test/workflow-pipeline-executor.test.js` 末尾追加（复用已有 import）：

```js
test('executor 使用 codegen.subtaskDir：--dir=父目录、--workflow=目录名、无 --context', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd2-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc2-'));
  const us = 'US000003-20260103-z';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'subp-'));
  const subtaskDir = path.join(parent, '20261214_120000_abcdef');
  fs.mkdirSync(subtaskDir, { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: { prepareWorkOnBase: async () => ({ workBranch: 'master' }), commitAll: async () => ({ commit: 'c' }), pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }) },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false, subtaskDir } },
    job: { jobId: 'j_2' },
    runner: { run: async (o) => { captured = o.spec; return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(captured.args.find((a) => a.startsWith('--dir=')), `--dir=${parent}`);
  assert.equal(captured.args.find((a) => a.startsWith('--workflow=')), '--workflow=20261214_120000_abcdef');
  assert.ok(!captured.args.some((a) => a.startsWith('--context=')));
});

test('executor 无 subtaskDir 回退全局 300 且带 --context', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd3-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc3-'));
  const us = 'US000004-20260104-w';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const workflowsDir = path.join(docs, 'workflows_timer');
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir, stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: { prepareWorkOnBase: async () => ({ workBranch: 'master' }), commitAll: async () => ({ commit: 'c' }), pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }) },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false } },
    job: { jobId: 'j_3' },
    runner: { run: async (o) => { captured = o.spec; return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(captured.args.find((a) => a.startsWith('--dir=')), `--dir=${workflowsDir}`);
  assert.equal(captured.args.find((a) => a.startsWith('--workflow=')), '--workflow=300_代码生成工作流');
  assert.ok(captured.args.some((a) => a.startsWith('--context=')));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test "server/test/workflow-pipeline-executor.test.js"`
Expected: FAIL（仍用全局 `--dir/--workflow`，或 subtask 用例断言不符）

- [ ] **Step 3: 实现 executor 改动**

`server/workflow-pipeline/executor.js`：把当前第 4 步构造 `spec` 的代码（约 84-94 行）整体替换为：

```js
    // 4) AI 前 3 步（优先用入队时生成的子工作流快照）
    const script = path.join(appDir, 'server', 'run-workflow-steps.mjs');
    const subtaskDir = String(c.subtaskDir || '').trim();
    const useSubtask = !!subtaskDir && fs.existsSync(subtaskDir);
    const ctxText = `本次方案：${us}\n文档仓：${docsDir}\n代码仓：${codeDir}`;
    const baseArgs = useSubtask
      ? [script, `--dir=${path.dirname(subtaskDir)}`, `--workflow=${path.basename(subtaskDir)}`, '--until=提交代码']
      : [script, `--dir=${workflowsDir}`, '--workflow=300_代码生成工作流', '--until=提交代码'];
    const spec = {
      bin: process.execPath,
      args: [
        ...baseArgs,
        `--us=${us}`, `--docs-dir=${docsDir}`, `--code-dir=${codeDir}`,
        ...(useSubtask ? [] : [`--context=${ctxText}`]),
        ...(c.agent ? [`--agent-args=run --agent ${c.agent} {prompt}`] : []),
      ],
      cwd: codeDir,
    };
    const ai = await runner.run({ runId: job.jobId, spec, logPath, timeoutMs: remaining() });
    if (ai.spawnError || ai.timedOut || ai.exitCode !== 0) {
      return fail(ai.timedOut ? 'timeout' : 'ai-failed');
    }
```

（`fs`、`path` 已在文件顶部 import；`fail` 定义在其上方，保持不变。）

- [ ] **Step 4: 运行确认通过**

Run: `node --test "server/test/workflow-pipeline-executor.test.js"`
Expected: PASS（含原有 + 新增 3 个用例全过）

- [ ] **Step 5: 提交**

```bash
git add server/workflow-pipeline/executor.js server/test/workflow-pipeline-executor.test.js
git commit -m "feat(workflow-pipeline): executor runs per-US subtask workflow"
```

---

### Task 4: 全量校验 + 端到端（dev）

- [ ] **Step 1: 服务端全部单测**

Run: `node --test "server/test/*.test.js"`
Expected: 全绿

- [ ] **Step 2: 类型 + i18n**

Run: `npm.cmd run typecheck`
Run: `npm.cmd run check:i18n`
Expected: 通过

- [ ] **Step 3: 端到端验证（在已配好的沙箱仓上，不跑 AI、不推送）**

前提：dev 后端在 `:33333`；流水线 `default` 指向沙箱（`solutionDir=<沙箱>/docs/version`、`codeDir=<沙箱根>`）。为安全用 `gateCheck=true`，这样 codegen 会在 doc-gate 处失败、不跑 AI、不推送。PowerShell：

```powershell
$base="http://127.0.0.1:33333"
function PostJson($u,$o){ Invoke-RestMethod -Uri ($base+$u) -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($o|ConvertTo-Json -Depth 8))) }
# 1) 关自动、设配置
PostJson '/api/pipeline/config' @{autoDev=$false; watch=$false; gateCheck=$true; autoMerge=$false} | Out-Null
# 2) 基线到当前 HEAD（避免补跑历史）
$d="<沙箱根>\docs\version"; $h=(git -C $d rev-parse HEAD).Trim()
PostJson '/api/pipeline/run' @{id='default'; baseline=$true; head=$h} | Out-Null
# 3) 造一个新 US 并提交（ASCII 名，避开编码问题）
$us="F0099-SubtaskTest/US999002-20261214-SubtaskE2E"
$u=Join-Path $d ($us -replace '/','\'); New-Item -ItemType Directory -Force -Path $u | Out-Null
"# test" | Set-Content -LiteralPath (Join-Path $u '方案设计.md') -Encoding UTF8
"# test" | Set-Content -LiteralPath (Join-Path $u '验收清单.md') -Encoding UTF8
git -C $d add ($us -replace '\\','/') ; git -C $d commit -m "test(US999002): subtask e2e fixture" | Out-Null
# 4) 开自动，等 ~20s
PostJson '/api/pipeline/config' @{autoDev=$true; watch=$true} | Out-Null
Start-Sleep -Seconds 20
```

- [ ] **Step 4: 验证快照 + 作业下发 subtaskDir**

```powershell
$root="$env:USERPROFILE\.local\share\void\ports\33333\workflows_timer_subtask"
Get-ChildItem -Path $root -Recurse -Filter "100_任务提示词.md" | Select-Object FullName
$jobs=(Invoke-RestMethod -Uri "$base/api/scheduler/jobs?limit=80").jobs
$job=$jobs | Where-Object { $_.methodName -eq 'codegen' } | Select-Object -First 1
($job.paramStr | ConvertFrom-Json).task.codegen.subtaskDir
(Invoke-RestMethod -Uri "$base/api/pipeline/state").items | ConvertTo-Json -Depth 6
```

Expected:
- 存在 `.../workflows_timer_subtask/default/F0099-SubtaskTest_US999002-.../<stamp>_<hash>/100_任务提示词.md`，同目录含 `200_编码实现.md` 等、无 `100_读取需求与方案.md`；
- codegen 作业 `paramStr.task.codegen.subtaskDir` 非空且等于该目录；
- pipeline state 该项 `status=failed`、`error=doc-gate:gate_missing`、`gateBlocked=true`（预期，无 pregate）。

- [ ] **Step 5: 收尾关闭自动**

```powershell
PostJson '/api/pipeline/config' @{autoDev=$false; watch=$false} | Out-Null
```

- [ ] **Step 6: 提交（如端到端验证期间对代码无新增改动则跳过）**

---

## 自查（Self-Review）

- **Spec 覆盖**：目录（Task1）、提示词（Task1 `subtaskPrompt`）、替换 100（Task1）、`subtaskDir` 下发（Task2）、executor 使用 + 回退（Task3）、30 天清理（Task1、Task2 入队时调用）、失败不入队（Task2 `sub.error` 返回）、并发沿用队列（无需改）、i18n（Task1 Step5）、测试（Task1/2/3 + Task4 E2E）——均覆盖。
- **占位符**：无 TBD/TODO；E2E 中的 `<沙箱根>` 为运行期已知值占位（执行时替换为实际路径）。
- **类型一致**：`createSubtaskWorkflow` 返回 `{dir, workflowId}` 或 `{error,message}`；`codegen.subtaskDir` 字符串；executor 用 `path.dirname/basename` 与 mount 写入一致；`pruneSubtasks({subtaskRoot,maxAgeDays,now})` 单/复调用一致。

---

## 实现追加（执行中需求变更）

1. `300_代码生成工作流` 移到 `200_开发工作流【Every：15s】/` 下（seed + 运行期），新增 `findCodegenWorkflow` 兼容顶层/嵌套两种布局；mount 在每次入队时解析 source，executor 回退时也用它。
2. `workflow-store.js` 的 `migrateOldLayout`/`writeAll` 保留「工作流目录下直接放 `.md` 的直接子目录」为子工作流模板（不压平、不删除）；旧 4 级仍压平。新增单测覆盖。
3. `200/100_检查并加任务.md` 描述补充：检测到后、入队前，先生成一次性子工作流到临时目录，再入队。
4. 验证：`server` 全量测试 1466（1465 pass / 0 fail / 1 skipped）、`check:i18n` 通过；dev 端到端确认 `workflows_timer_subtask/<repo>/<US>/<stamp>_<hash>/100_任务提示词.md` 生成、codegen 作业 `codegen.subtaskDir` 指向该目录、state 记 `doc-gate:gate_missing`（gateCheck 下预期，不跑 AI/不推送）。
5. 同仓串行 + 方案去重：codegen 作业分区按代码仓路径固定（`hashPartition(topic, 'repo:<normCodeDir>', count)`），同一 `codeDir` 必同分区；`uniqueKey=<normDocsDir>#<us>` 稳定唯一，重复入队命中 `uk_active` 时 `/run` 返回 `deduped:true` 不报错。E2E 实测同仓两个 US 均落 `partition=11`、`uniqueKey` 规范化正确。
