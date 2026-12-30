# 调度队列权重与急件通道 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 队列权重默认 300，扫描目录任务（docscan/init）默认 800，`weight >= 800` 的作业入队后被独立急件通道立即领取执行（即使所在分区正忙）。

**Architecture:** 在 `shared/scheduler.js` 定义权重常量与归一化函数；任务创建/入队/派生路径统一走默认权重；`repository.claimUrgent` 跨分区按权重抢占 `status=0` 的急件作业；`consumer` 新增与分区 loop 并行的急件轮询（并发上限 4）；`SchedulerStore` 启动时幂等回填旧任务权重。

**Tech Stack:** Node.js 24 ESM、`node:test` + `node:assert/strict`、`node:sqlite`（测试用 SQLite 驱动）、Vue 前端无需改动。

**约束提醒（来自 AGENTS.md）：**
- 本仓库禁止未经明确要求自动 `commit` / `push`；本计划不含 commit 步骤。
- 命令在仓库根执行；PowerShell 下用 `npm.cmd`。单测：`node --test server/test/<file>.test.js`；服务端全量：`npm.cmd run test:server`。
- 禁止写死本机绝对路径；测试临时目录用 `os.tmpdir()`。

---

### Task 1: 权重常量、任务默认权重与存量回填

**Files:**
- Modify: `shared/scheduler.js`
- Modify: `server/scheduler/store.js`
- Test: `server/test/scheduler-store.test.js`

- [ ] **Step 1: 写失败测试（追加到 `server/test/scheduler-store.test.js` 文件末尾）**

```js
test('weight defaults: shell 300, explicit 0 kept, legacy 0 backfilled (docscan/init 800)', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify([
    { id: 't_old_shell', name: 'old', enabled: true, type: 'shell', command: 'echo', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } }, weight: 0, createdAt: 1, updatedAt: 1 },
    { id: 't_old_scan', name: 'scan', enabled: true, once: true, type: 'docscan', docscan: { base: dir, mode: 'detect' }, schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } }, weight: 0, createdAt: 1, updatedAt: 1 },
    { id: 't_old_init', name: 'init', enabled: true, once: true, type: 'init', init: { base: dir }, schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } }, weight: 0, createdAt: 1, updatedAt: 1 },
    { id: 't_old_custom', name: 'c', enabled: true, type: 'shell', command: 'echo', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } }, weight: 900, createdAt: 1, updatedAt: 1 },
  ]), 'utf8');
  const store = new SchedulerStore({ dir });
  assert.equal(store.getTask('t_old_shell').weight, 300);
  assert.equal(store.getTask('t_old_scan').weight, 800);
  assert.equal(store.getTask('t_old_init').weight, 800);
  assert.equal(store.getTask('t_old_custom').weight, 900);
  const again = new SchedulerStore({ dir });
  assert.equal(again.getTask('t_old_scan').weight, 800);
  assert.equal(again.getTask('t_old_shell').weight, 300);
  const created = again.createTask(shellTask()).task;
  assert.equal(created.weight, 300);
  const explicitZero = again.createTask(shellTask({ name: 'z', weight: 0 })).task;
  assert.equal(explicitZero.weight, 0);
  const scan = again.createTask({
    name: 'scan2', type: 'docscan', docscan: { base: dir, mode: 'audit' }, once: true,
    schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
  }).task;
  assert.equal(scan.weight, 800);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test server/test/scheduler-store.test.js`
Expected: FAIL（`created.weight` 实际为 `0`，`t_old_shell.weight` 实际为 `0`）

- [ ] **Step 3: 实现**

`shared/scheduler.js` 末尾追加：

```js
export const SCHED_DEFAULT_WEIGHT = 300;
export const SCHED_SCAN_TASK_WEIGHT = 800;
export const SCHED_URGENT_MIN_WEIGHT = 800;
export const SCHED_URGENT_CONCURRENCY_DEFAULT = 4;

export function normalizeTaskWeight(value, type) {
  if (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))) return Number(value);
  return type === 'docscan' || type === 'init' ? SCHED_SCAN_TASK_WEIGHT : SCHED_DEFAULT_WEIGHT;
}
```

`server/scheduler/store.js`：
1. 顶部增加导入：

```js
import { normalizeTaskWeight, SCHED_DEFAULT_WEIGHT, SCHED_SCAN_TASK_WEIGHT } from '@devflow/shared/scheduler';
```

2. 构造函数在 `this._purgeUnsupportedTasks();` 之后调用 `this._backfillWeights();`。
3. 新增方法（放在 `_purgeUnsupportedTasks()` 后面）：

```js
  _backfillWeights() {
    const isScan = (t) => !!t && (t.type === 'docscan' || t.type === 'init');
    let changed = false;
    const touched = [];
    for (const task of this.tasks) {
      const w = Number(task.weight);
      const hasValue = task.weight !== null && task.weight !== undefined && task.weight !== '' && Number.isFinite(w);
      if (hasValue && w !== 0) continue;
      const next = isScan(task) ? SCHED_SCAN_TASK_WEIGHT : SCHED_DEFAULT_WEIGHT;
      if (task.weight !== next) {
        task.weight = next;
        changed = true;
        touched.push(task);
      }
    }
    if (!changed) return;
    this.saveTasks();
    for (const task of touched) this._syncManifest(task);
  }
```

4. `_buildTask` 中把：

```js
      weight: Number(input.weight) || 0,
```

替换为：

```js
      weight: normalizeTaskWeight(input.weight, input.type),
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test server/test/scheduler-store.test.js`
Expected: PASS（全部用例通过）

---

### Task 2: 服务层默认权重、`claimUrgent` 数据访问/服务/代理、建表默认值

**Files:**
- Modify: `server/scheduler/queue/service.js`
- Modify: `server/scheduler/queue/repository.js`
- Modify: `server/scheduler/queue/index.js`
- Modify: `server/scheduler/queue/schema.js`
- Test: `server/test/scheduler-queue-service.test.js`
- Test: `server/test/scheduler-queue-sqlite.test.js`

- [ ] **Step 1: 写失败测试**

`server/test/scheduler-queue-service.test.js` 文件末尾追加：

```js
test('enqueueTask weight defaults: missing 300, explicit 0 kept, docscan 800', async () => {
  const { svc, driver } = await setup();
  const base = { ...task };
  delete base.weight;
  const r1 = await svc.enqueueTask({ ...base, id: 't_default' }, { trigger: 'schedule' });
  assert.equal(r1.job.weight, 300);
  assert.equal(JSON.parse(r1.job.paramStr).task.weight, 300);
  const r2 = await svc.enqueueTask({ ...task, id: 't_zero', weight: 0 }, { trigger: 'schedule' });
  assert.equal(r2.job.weight, 0);
  const scanTask = { ...base, id: 't_scan', type: 'docscan', docscan: { base: 'x', mode: 'detect' } };
  const r3 = await svc.enqueueTask(scanTask, { trigger: 'schedule' });
  assert.equal(r3.job.weight, 800);
  await driver.close();
});

test('claimUrgent: crosses partitions and only claims weight>=800', async () => {
  const { svc, driver } = await setup();
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  const low = (await svc.enqueueTask({ ...task, id: 't_low', uniqueKey: 'low', weight: 300, partitionId: 3 }, { trigger: 'schedule' })).job;
  const high = (await svc.enqueueTask({ ...task, id: 't_high', uniqueKey: 'high', weight: 800, partitionId: 7 }, { trigger: 'schedule' })).job;
  const claimed = await svc.claimUrgent({ worker });
  assert.equal(claimed.jobId, high.jobId);
  assert.equal(claimed.status, 3);
  assert.equal(claimed.workIP, 'w:1');
  assert.equal(await svc.claimUrgent({ worker }), null);
  const claimedLow = await svc.claim({ partitionId: low.partitionId, worker });
  assert.equal(claimedLow.jobId, low.jobId);
  await driver.close();
});
```

`server/test/scheduler-queue-sqlite.test.js` 文件末尾追加：

```js
test('claimUrgent: cross-partition weight>=minWeight, respects onlyLocal/traceId/createTime, conditional claim', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('low', { partitionId: 5, weight: 300, traceId: 'LOW' }));
  await repo.insertJob(job('highA', { partitionId: 7, weight: 800, traceId: 'A', onlyLocal: 1, createMachineId: 'm1' }));
  await repo.insertJob(job('highB', { partitionId: 9, weight: 900, traceId: 'B', createMachineId: 'm2' }));
  await repo.insertJob(job('highB2', { partitionId: 3, weight: 800, traceId: 'B', createMachineId: 'm2' }));
  await repo.insertJob(job('future', { partitionId: 1, weight: 800, traceId: 'F', createTime: 100 }));
  const w = { machineId: 'm1', hostport: 'w:1' };
  const first = await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 });
  assert.equal(first.jobId, 'highB');
  assert.equal(first.status, 3);
  const second = await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 });
  assert.equal(second.jobId, 'highA');
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 }), null);
  await repo.updateJob('highB', { status: 1, lastUpdateTime: 10 });
  assert.equal((await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 })).jobId, 'highB2');
  await repo.updateJob('highB2', { status: 1, lastUpdateTime: 10 });
  assert.equal((await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100 })).jobId, 'future');
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100 }), null);
  assert.equal((await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100, minWeight: 300 })).jobId, 'low');
  await driver.close();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test server/test/scheduler-queue-service.test.js server/test/scheduler-queue-sqlite.test.js`
Expected: FAIL（`svc.claimUrgent is not a function` / `repo.claimUrgent is not a function`；默认权重断言为 0）

- [ ] **Step 3: 实现**

`server/scheduler/queue/repository.js`：
1. 新增函数（放在现有 `claim` 之后）：

```js
  async function claimUrgent({ machineId, hostport, now, minWeight = 800 }) {
    const category = classify(now);
    return driver.transaction(async (tx) => {
      const rows = await tx.query(
        `SELECT * FROM t_sched_job j
          WHERE j.topic=? AND j.status=0
            AND j.weight>=?
            AND (j.onlyLocal=0 OR j.createMachineId=?)
            AND j.createTime<=?
            AND NOT EXISTS (
              SELECT 1 FROM t_sched_job r
              WHERE r.topic=j.topic AND r.traceId=j.traceId AND r.status=3
            )
          ORDER BY j.weight DESC, j.createTime ASC, j.lastUpdateTime ASC LIMIT 1`,
        [topic, Number(minWeight), machineId, now],
      );
      const row = rows[0];
      if (!row) return null;
      const r = await tx.run(
        'UPDATE t_sched_job SET status=3, workIP=?, lastUpdateTime=?, startTime=?, category=? WHERE jobId=? AND status=0',
        [hostport, now, now, category, row.jobId],
      );
      if (!r.changes) return null;
      return { ...row, status: 3, workIP: hostport, lastUpdateTime: now, startTime: now, category };
    });
  }
```

2. 返回对象中加入 `claimUrgent`：

```js
  return {
    insertJob, updateJob, getJob, deleteJob, listJobs, claim, claimUrgent, summary, partitionStats,
```

`server/scheduler/queue/service.js`：
1. 顶部把导入扩展为：

```js
import {
  SCHED_QUEUE_TOPIC, SCHED_PARTITION_COUNT_DEFAULT, SchedulerJobStatus as S,
  SCHED_URGENT_MIN_WEIGHT, normalizeTaskWeight,
} from '@devflow/shared/scheduler';
```

2. `buildSnapshot` 中 `weight: Number(task.weight) || 0,` → `weight: normalizeTaskWeight(task.weight, task.type),`
3. `enqueueTask` 作业行中 `weight: Number(task.weight) || 0,` → `weight: normalizeTaskWeight(effectiveTask.weight, effectiveTask.type),`
4. `enqueueExternalJob` 作业行中 `weight: Number(job.weight) || 0,` → `weight: normalizeTaskWeight(job.weight, null),`

5. `claim` 之后新增：

```js
  async function claimUrgent({ worker, minWeight = SCHED_URGENT_MIN_WEIGHT }) {
    return repo.claimUrgent({ topic, machineId: worker.machineId, hostport: worker.hostport, now: now(), minWeight });
  }
```

6. 返回对象加入 `claimUrgent`（放在 `claim` 旁边）：

```js
    topic, repo, partitionCount, enqueueTask, enqueueExternalJob, updateExternalJob, approve, reject, cancel, claim, claimUrgent, complete,
```

`server/scheduler/queue/index.js`：代理方法名数组加入 `'claimUrgent'`：

```js
  for (const name of ['partitionCount', 'enqueueTask', 'enqueueExternalJob', 'updateExternalJob', 'approve', 'reject', 'cancel', 'claim', 'claimUrgent', 'complete', 'retry',
```

`server/scheduler/queue/schema.js`：两处建表默认值 `weight ... DEFAULT 0` 改为 `DEFAULT 300`（MySQL 第 27 行、SQLite 第 81 行）：

```sql
    weight INT NOT NULL DEFAULT 300,
```

```sql
    status INTEGER NOT NULL, weight INTEGER NOT NULL DEFAULT 300, runtime INTEGER,
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test server/test/scheduler-queue-service.test.js server/test/scheduler-queue-sqlite.test.js`
Expected: PASS

---

### Task 3: `engine.spawnOneOff` 透传权重；docscan/init 任务权重 800

**Files:**
- Modify: `server/scheduler/engine.js`
- Modify: `server/workflow-pipeline/mount.js`
- Test: `server/test/scheduler-engine.test.js`
- Test: `server/test/workflow-pipeline-mount.test.js`

- [ ] **Step 1: 写失败测试**

`server/test/scheduler-engine.test.js` 的「到点不直接执行」用例：
- 在 `tasks.push({ id: 't1', name: '定时', enabled: true, type: 'ai',` 的对象里加 `weight: 800,`（放在 `type: 'ai',` 后面）；
- 在 `assert.equal(enq[0].timerTaskId, 't1', ...)` 后加：

```js
  assert.equal(enq[0].weight, 800, '派生的一次性任务应继承源任务权重');
```

`server/test/workflow-pipeline-mount.test.js`：
- 在 `POST /api/pipeline/doc-analyze enqueues docscan detect; bad base returns 400` 用例中 `assert.ok(task.uniqueKey.startsWith('docscan:detect:'));` 后加：

```js
  assert.equal(task.weight, 800);
```

- 在 `POST /api/pipeline/init 建 init 任务；非法 base 返回 400` 用例中 `assert.equal(res.body.taskId, state.enqueued[0].task.id);` 后加：

```js
  assert.equal(state.enqueued[0].task.weight, 800);
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test server/test/scheduler-engine.test.js server/test/workflow-pipeline-mount.test.js`
Expected: FAIL（`enq[0].weight` 为 `undefined`；`task.weight` 为 `undefined`）

- [ ] **Step 3: 实现**

`server/scheduler/engine.js` `spawnOneOff` 的 `input` 对象中，`uniqueKey: \`timer:${task.id}\`, partitionId: task.partitionId,` 这一行后加：

```js
      weight: task.weight,
```

`server/workflow-pipeline/mount.js`：
1. 顶部 import 区加：

```js
import { SCHED_SCAN_TASK_WEIGHT } from '@devflow/shared/scheduler';
```

2. `ensureInitTask` 的 `input`（`uniqueKey: 'init:' + normBasePath(resolved),` 行后）加：

```js
      weight: SCHED_SCAN_TASK_WEIGHT,
```

3. `ensureDocScanTask` 的 `input`（`uniqueKey: \`docscan:${mode}:${normBasePath(resolved)}\`,` 行后）加：

```js
      weight: SCHED_SCAN_TASK_WEIGHT,
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test server/test/scheduler-engine.test.js server/test/workflow-pipeline-mount.test.js`
Expected: PASS

---

### Task 4: consumer 急件通道（跨分区立即领取 + 并发上限）

**Files:**
- Modify: `server/scheduler/queue/consumer.js`
- Test: `server/test/scheduler-queue-consumer.test.js`

- [ ] **Step 1: 写失败测试（追加到 `server/test/scheduler-queue-consumer.test.js` 文件末尾）**

```js
test('urgent lane: claims weight>=800 across partitions via claimUrgent and caps concurrency', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'scan', type: 'shell', command: 'echo', noAi: true,
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const makeJob = (jobId) => ({
    jobId, partitionId: 0, maxRunMilliSecond: 10000,
    paramStr: JSON.stringify({ task, trigger: 'manual' }),
  });
  const pending = [makeJob('u1'), makeJob('u2'), makeJob('u3')];
  const claimed = [];
  const completed = [];
  const gates = [];
  const queue = {
    claim: async () => null,
    claimUrgent: async () => { const j = pending.shift() || null; if (j) claimed.push(j.jobId); return j; },
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed.push({ id, ...r }); },
    listJobs: async () => [],
    getJob: async () => null,
  };
  const runner = {
    run: ({ runId }) => new Promise((resolve) => {
      gates.push({ runId, resolve: () => resolve({ exitCode: 0, timedOut: false, durationMs: 1, stdout: '' }) });
    }),
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
    urgentConcurrency: 2, urgentMinWeight: 800,
  });
  await c.runUrgentOnce();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(claimed, ['u1', 'u2']);
  assert.equal(gates.length, 2);
  gates.shift().resolve();
  await new Promise((r) => setTimeout(r, 20));
  await c.runUrgentOnce();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(claimed, ['u1', 'u2', 'u3']);
  gates.shift().resolve();
  await new Promise((r) => setTimeout(r, 20));
  gates.shift().resolve();
  for (let i = 0; i < 100 && completed.length < 3; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(completed.length, 3);
  assert.ok(completed.every((r) => r.status === 1));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test server/test/scheduler-queue-consumer.test.js`
Expected: FAIL（`c.runUrgentOnce is not a function`）

- [ ] **Step 3: 实现 `server/scheduler/queue/consumer.js`**

1. 顶部导入改为：

```js
import { SchedulerJobStatus as S, SCHED_REPORT_MAX_BYTES, SCHED_URGENT_MIN_WEIGHT, SCHED_URGENT_CONCURRENCY_DEFAULT } from '@devflow/shared/scheduler';
```

2. `createConsumer` 参数列表增加：

```js
  worker, logger = console, now = () => Date.now(), pollMs = 1000,
  urgentConcurrency = SCHED_URGENT_CONCURRENCY_DEFAULT, urgentMinWeight = SCHED_URGENT_MIN_WEIGHT,
```

3. 在 `let stopped = false;` 后加：

```js
  const urgent = { timer: null, busy: false, running: 0 };
```

4. 在 `runOnce` 之后新增：

```js
  // 急件通道：跨分区领取 weight>=urgentMinWeight 的排队作业，与分区 loop 并行执行，不受分区 busy 限制。
  async function runUrgentOnce() {
    if (stopped || urgent.busy || typeof queue.claimUrgent !== 'function') return;
    urgent.busy = true;
    try {
      while (!stopped && urgent.running < urgentConcurrency) {
        const job = await queue.claimUrgent({ worker, minWeight: urgentMinWeight });
        if (!job) break;
        urgent.running += 1;
        void execute(job)
          .catch((e) => logger?.error?.('scheduler urgent consumer failed', e))
          .finally(() => { urgent.running -= 1; });
      }
    } catch (e) {
      logger?.error?.('scheduler urgent consumer failed', e);
    } finally {
      urgent.busy = false;
    }
  }

  function ensureUrgentLoop() {
    if (urgent.timer || stopped) return;
    urgent.timer = setInterval(() => { void runUrgentOnce(); }, pollMs);
    urgent.timer.unref?.();
    void runUrgentOnce();
  }
```

5. `setPartitions(ids)` 末尾（两个 for 循环之后）加：

```js
    ensureUrgentLoop();
```

6. `stop()` 中清掉急件定时器：

```js
  function stop() {
    stopped = true;
    for (const loop of loops.values()) clearInterval(loop.timer);
    loops.clear();
    if (urgent.timer) { clearInterval(urgent.timer); urgent.timer = null; }
    urgent.running = 0;
    callbacks.clear();
  }
```

7. 返回对象加入 `runUrgentOnce`：

```js
  return { execute, runOnce, runUrgentOnce, wake, setPartitions, stopJob, stopTask, handleCallback, verifyJobToken, nudgeJob, stop, isJobRunning, runningJobIds: () => [...running.keys()] };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test server/test/scheduler-queue-consumer.test.js`
Expected: PASS

---

### Task 5: 全量回归验证

- [ ] **Step 1: 跑服务端全部单测**

Run: `npm.cmd run test:server`
Expected: 全部 PASS（含 `scheduler-queue-*`、`scheduler-engine`、`scheduler-store`、`workflow-pipeline-*`）

- [ ] **Step 2: 跑 i18n 检查（未新增用户可见文案，应保持通过）**

Run: `npm.cmd run check:i18n`
Expected: PASS

- [ ] **Step 3: 检查本次改动范围**

Run: `git status --short -- shared/scheduler.js server/scheduler server/workflow-pipeline/mount.js server/test docs/superpowers`
Expected: 仅包含本计划涉及文件与两份文档，无临时文件。

---

## 设计对照（Spec Coverage）

- 4.1 常量 → Task 1（`shared/scheduler.js`）
- 4.2 默认权重与写入 → Task 1（store）、Task 2（service/schema）、Task 3（engine/mount）
- 4.3 急件通道 → Task 2（repository/service/index）+ Task 4（consumer）
- 4.4 存量迁移 → Task 1（`_backfillWeights`）
- 4.5 兼容与边界 → Task 2/4 测试（onlyLocal、traceId、createTime、审批不参与、并发上限）
- 6 测试计划 → Task 1–5 各用例
