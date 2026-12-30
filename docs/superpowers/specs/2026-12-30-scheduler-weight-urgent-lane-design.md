# 调度队列权重与急件通道设计（扫描目录任务立即调度）

- 日期：2026-12-30
- 状态：已确认，待实现
- 范围：`server/scheduler/queue/*`、`server/scheduler/store.js`、`server/scheduler/engine.js`、`server/workflow-pipeline/mount.js`、`shared/scheduler.js`

## 1. 背景与问题

现场反馈：定时任务/文件夹扫描任务“排队慢、有时一直调度不到”。

已确认的根因（读代码 + 查运行库）：

1. 作业 `weight` 默认 `0`（`server/scheduler/store.js` 的 `_buildTask`、`server/scheduler/queue/service.js` 的 `buildSnapshot` / `enqueueTask`、`t_sched_job.weight` 列默认值均为 0），领取排序是 `ORDER BY weight DESC, createTime ASC`（`server/scheduler/queue/repository.js` 的 `claim`），所有任务权重相同时退化为纯 FIFO。
2. 作业按 `partitionId` 领取，`server/scheduler/queue/consumer.js` 的 `setPartitions` 为每个分区起一个定时器，`runOnce` 用 `loop.busy` 保证**同一分区同一时刻只执行一个作业**（`await execute(job)` 直到作业结束才释放）。只要该分区正在跑长任务（AI/工作流），后来入队的作业即使权重更高也只能等它跑完，无法“插队执行”。
3. `docscan` / `init` 任务创建时未传 `weight`（`server/workflow-pipeline/mount.js` 的 `ensureDocScanTask` / `ensureInitTask`），落到 `0`。

## 2. 目标与非目标

目标：

- 任务队列权重默认值由 `0` 改为 `300`。
- 所有“扫描目录任务”（`type` 为 `docscan` 或 `init`，含 `docscan` 的 `detect|apply|audit|audit-write` 四种模式）默认权重 `800`。
- 入队后“马上调度到”：`weight >= 800` 的作业走**独立急件通道**，即使所在分区正在执行长任务也能立即被领取执行，不排队等待。
- 兼容现有表结构、API 与前端展示，不破坏既有分区串行语义（`weight < 800` 的普通作业仍按原分区 FIFO/权重顺序串行执行）。
- 补齐单元测试，现有调度测试全部保持通过。

非目标：

- 不改动前端页面结构与“优先级”语义（`PUT /api/scheduler/jobs/:id/priority` 继续修改作业权重）。
- 不允许急件抢占/终止已在运行的普通作业（只保证未被领取的急件立即被领取执行）。
- 不改动分区数量、分区哈希规则与 worker 分区分配算法。
- 不引入新的数据库表或新列。

## 3. 方案对比与结论

| 方案 | 做法 | 结论 |
| --- | --- | --- |
| A. 独立急件通道（采用） | 新增跨分区 `claimUrgent`，consumer 增加急件轮询与并发执行，不依赖分区 `loop.busy` | 改动面小，真正“入队即跑”，多 worker 事务抢占安全 |
| B. 预留专用分区 | 扫描任务固定路由到专用分区并对该分区放宽串行 | 分区数固定、参与 worker 分配与 rehash，同分区多急件仍要另做并发，复杂 |
| C. 放宽分区 loop busy | 领取后不 `await execute`，让分区内并发 | 普通作业也失去分区串行约束，并发失控，语义混乱 |

结论：采用方案 A，急件并发上限默认 `4`。

## 4. 详细设计

### 4.1 常量（`shared/scheduler.js`）

新增并导出：

```js
export const SCHED_DEFAULT_WEIGHT = 300;
export const SCHED_SCAN_TASK_WEIGHT = 800;
export const SCHED_URGENT_MIN_WEIGHT = 800;
export const SCHED_URGENT_CONCURRENCY_DEFAULT = 4;
```

“不排队”判定边界为 `weight >= SCHED_URGENT_MIN_WEIGHT`（即 `>= 800`）。这样扫描任务默认 `800` 正好命中；用户原话“超过 800 不排队”按 `>= 800` 落地，避免扫描任务还要额外 +1。

### 4.2 任务权重默认值与写入

1. `server/scheduler/store.js` `_buildTask`：
   - `weight` 缺失/`null`/空串/非有限数时取 `SCHED_DEFAULT_WEIGHT`；显式数字（含 `0`、负数）原样保留。
2. `server/scheduler/queue/service.js`：
   - `buildSnapshot` 中 `task.weight` 缺省同样回退 `SCHED_DEFAULT_WEIGHT`。
   - `enqueueTask` 生成作业行时 `weight` 取 `effectiveTask.weight`，缺省回退 `SCHED_DEFAULT_WEIGHT`。
   - `enqueueExternalJob` 的 `weight` 缺省回退 `SCHED_DEFAULT_WEIGHT`。
3. `server/workflow-pipeline/mount.js`：
   - `ensureDocScanTask` 的 `input` 增加 `weight: SCHED_SCAN_TASK_WEIGHT`。
   - `ensureInitTask` 的 `input` 增加 `weight: SCHED_SCAN_TASK_WEIGHT`。
   - `enqueueDocScan` / `enqueueInit` 入队时用任务对象展开，权重随任务快照进入作业。
4. `server/scheduler/engine.js` `spawnOneOff`：
   - 生成一次性任务 `input` 时透传 `weight: task.weight`，避免周期任务派生的作业丢权重。
5. `server/scheduler/queue/schema.js`：
   - `t_sched_job.weight` 的建表默认值由 `0` 改为 `300`（仅对新建库生效；应用层始终显式写值，无需迁移表结构）。

### 4.3 急件通道

#### 4.3.1 数据访问层（`server/scheduler/queue/repository.js`）

新增 `claimUrgent({ machineId, hostport, now, minWeight })`：

- 事务内查询：

```sql
SELECT * FROM t_sched_job j
 WHERE j.topic=? AND j.status=0
   AND j.weight >= ?
   AND (j.onlyLocal=0 OR j.createMachineId=?)
   AND j.createTime<=?
   AND NOT EXISTS (
     SELECT 1 FROM t_sched_job r
     WHERE r.topic=j.topic AND r.traceId=j.traceId AND r.status=3
   )
 ORDER BY j.weight DESC, j.createTime ASC, j.lastUpdateTime ASC
 LIMIT 1
```

- 命中后执行条件更新：`UPDATE t_sched_job SET status=3, workIP=?, lastUpdateTime=?, startTime=?, category=? WHERE jobId=? AND status=0`；`changes === 0` 视为未抢到，返回 `null`（防止 MySQL 下并发 worker 重复领取同一行）。
- 返回行结构与原 `claim` 一致（`status=3`、`workIP`、`startTime`、`category`）。
- **不限制 `partitionId`**，这是与 `claim` 的核心差异。

#### 4.3.2 服务层（`server/scheduler/queue/service.js` 与 `index.js`）

- `service` 新增 `claimUrgent({ worker, minWeight })`，调用 `repo.claimUrgent({ topic, machineId: worker.machineId, hostport: worker.hostport, now: now(), minWeight })`。
- `queue/index.js` 的代理方法名列表加入 `'claimUrgent'`。

#### 4.3.3 消费层（`server/scheduler/queue/consumer.js`）

- `createConsumer` 增加参数 `urgentConcurrency = SCHED_URGENT_CONCURRENCY_DEFAULT`、`urgentMinWeight = SCHED_URGENT_MIN_WEIGHT`。
- 新增急件轮询：
  - 定时器周期 `pollMs`（1s），与分区 loop 并行；不检查任何分区的 `loop.busy`。
  - 维护 `urgentRunning` 计数（或用 `Set` 记录急件 jobId）；每次 tick 在 `urgentRunning < urgentConcurrency` 时循环调用 `queue.claimUrgent(...)`，每抢到一条就以 `void execute(job).finally(...)` 并发执行，直到抢不到或达到并发上限。
  - 同一 tick 用 `urgentBusy` 防重入，避免上一轮未结束时叠加。
  - 急件执行的日志、回调、报告、`complete`、取消/停止逻辑全部复用现有 `execute(job)`，不新增分支。
- 生命周期：
  - `setPartitions(ids)` 首次调用时启动急件定时器（worker 已上线即开始巡视急件）；`stop()` 中清理急件定时器并重置状态。
  - 原分区 `runOnce` / `loops` 逻辑保持不变。
- 安全性：
  - 普通分区 `claim` 与急件 `claimUrgent` 都通过事务把 `status` 从 `0` 改 `3`，同一作业只会被一方领取；急件被分区 loop 抢先领取时，急件查询不到（`status!=0`）；反之分区 loop 抢不到。

### 4.4 存量任务权重迁移

- `SchedulerStore` 启动构造时执行一次幂等回填 `_backfillWeights()`：
  - 仅处理 `weight` 为 `0`、`null`、`undefined` 或非有限数的任务；
  - `type === 'docscan' || type === 'init'` → `800`；
  - 其他类型 → `300`；
  - 有变化才 `saveTasks()` 并同步受影响的 manifest；已有非 0 权重不变。
- 说明：旧版本 `_buildTask` 把所有未配置权重写成 `0`，无法区分“显式 0”与“旧默认值”，按旧默认值统一回填；如需极低优先级可后续通过接口再改。
- 迁移只改本机 `tasks.json` 与 manifest，不重写历史作业行。

### 4.5 兼容性与边界

- `setJobPriority` 允许范围 `[-1000000, 1000000]`，`300/800` 无需调整。
- 前端“优先级”列直接读取作业 `weight`，自动显示 `300/800`，无需改前端。
- `onlyLocal`、`createMachineId`、`createTime<=now`（`notBefore` 延迟入队）、同 `traceId` 运行中互斥等既有约束在急件查询中全部保留。
- 审批待审（`status=4`）作业不参与急件领取，沿用原 `approve` 流程。
- 急件并发上限防止批量扫描任务同时拉起过多 AI 进程；超出的急件仍按 `weight DESC, createTime ASC` 依次被领取。

## 5. 改动文件清单

- `shared/scheduler.js`：新增 4 个常量。
- `server/scheduler/store.js`：默认权重、`_backfillWeights()`。
- `server/scheduler/queue/service.js`：默认权重、`claimUrgent`。
- `server/scheduler/queue/repository.js`：`claimUrgent`。
- `server/scheduler/queue/index.js`：代理 `claimUrgent`。
- `server/scheduler/queue/consumer.js`：急件轮询与并发执行。
- `server/scheduler/queue/schema.js`：建表默认值 300。
- `server/scheduler/engine.js`：`spawnOneOff` 透传 `weight`。
- `server/workflow-pipeline/mount.js`：`ensureDocScanTask` / `ensureInitTask` 权重 800。
- `server/test/scheduler-queue-service.test.js`、`scheduler-queue-sqlite.test.js`、`scheduler-queue-consumer.test.js`、`scheduler-engine.test.js`、`scheduler-store.test.js`、`workflow-pipeline-mount.test.js`：补充用例。

## 6. 测试计划

1. 默认权重：创建不带 `weight` 的普通任务得到 `300`；显式 `weight: 0` 保留 `0`。
2. 扫描任务权重：`ensureDocScanTask`（四种模式）与 `ensureInitTask` 创建/更新后任务 `weight=800`。
3. 入队快照：`enqueueTask` 缺省权重任务 → 作业行 `weight=300`；`docscan/init` 任务 → 作业行 `weight=800`；`engine.spawnOneOff` 生成的作业继承源任务权重。
4. 急件领取：分区 0 有运行中长任务占住分区，`weight=800` 的作业分到分区 0 仍被 `claimUrgent` 跨分区立即领取；`weight=300` 不会被急件领取。
5. 并发上限：同一时刻 `claimUrgent` 返回多个急件时，consumer 并发执行数不超过 `urgentConcurrency`，完成后继续领取剩余急件。
6. 互斥：同 `traceId` 已有 `status=3` 作业时急件不领取；`onlyLocal=1` 且 `createMachineId` 不匹配时不领取；`createTime>now` 不领取。
7. 迁移：旧 `tasks.json` 中 `weight=0` 的 `docscan/init` 变为 800，其余变 300，非 0 权重不变，重复启动幂等。
8. 回归：现有 `scheduler-queue-*`、`scheduler-engine`、`workflow-pipeline-*` 测试全部通过。

命令：`npm.cmd run test:server`；涉及前端时 `npm.cmd run typecheck`（本方案不改前端）。

## 7. 风险与取舍

- **急件绕过分区串行**：同一目录的扫描任务与普通任务可能并发执行；靠 `uniqueKey` 活跃去重（`activeKey`）与同 `traceId` 运行中互斥降低冲突。
- **并发放大**：批量提交扫描任务时最多 `urgentConcurrency=4` 个同时跑，其余按权重/时间顺序等待，后续可按需调整常量。
- **历史作业**：迁移只改任务默认权重，老作业历史行权重不回溯，不影响新入队行为。
- **多 worker（MySQL）**：`claimUrgent` 采用条件更新并检查 `changes`，避免并发重复领取。
