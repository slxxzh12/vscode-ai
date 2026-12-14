# 每方案独立子工作流（workflows_timer_subtask）设计

日期：2026-12-14
状态：设计已确认（brainstorming），待写实现计划
关联：`2026-12-14-workflow-timer-codegen-pipeline-design.md`

## 1. 背景

现有代码生成流水线在 `200_开发工作流【Every：15s】` 检测到方案（US）变更后，通过
`POST /api/pipeline/run` 入队 `codegen` 作业；`server/workflow-pipeline/executor.js` 统一用
全局 `300_代码生成工作流` + `--context` 跑前 3 步（读取需求 / 编码 / 自验证）。

问题：所有方案共用同一份全局 `300` 工作流，无法为单个方案固化「本次只做哪个方案」的提示词；
且全局工作流被中途编辑会影响正在/将要运行的任务。需要为每个被检测到的方案生成一份**独立子工作流快照**。

## 2. 目标 / 非目标

目标：
- 检测到某 US 变更并准备入队 codegen 时，为该次任务生成一份独立子工作流（复制 `300` 全部内容 + 生成的提示词）。
- 子工作流放在 `workflows_timer_subtask/`，按方案 + 每次入队一份，保留 30 天。
- executor 用该子工作流执行，不再用全局 `300` + `--context`。
- 老任务（无子工作流）仍可回退到现有行为。
- **结构调整**：`300_代码生成工作流` 只是开发工作流的一部分，移动到 `200_开发工作流【Every：15s】/` 下（`findCodegenWorkflow` 同时兼容旧的顶层布局）。
- **200 说明补充**：在 `100_检查并加任务.md` 描述里写明“检测到之后、入队之前，先生成一次性子工作流放到临时目录，再入队”。

非目标：
- 不改检测脚本 `100_检查并加任务.js`（检测与入队仍走现有脚本 + `/api/pipeline/run`）。
- 不改前端流水线页签契约。
- 不改队列/重试/日志/串行机制。

## 3. 关键决策（需求确认）

1. 目录：`<数据目录>/workflows_timer_subtask/`。
2. 提示词内容：**路径 + 指令**（只写方案目录/文档仓/代码仓/基准分支并“只处理这一个 US”），AI 自己去读方案文件；不内联方案正文。
3. 提示词落位：**替换 `300` 的第一步** `100_读取需求与方案.md`，其余 `200/300/400/500/600` 原样拷贝。
4. 目录结构：`workflows_timer_subtask/<repoId>/<US 安全名>/<时间戳>_<短哈希>/`（每方案每次入队一份快照）。
5. 清理：保留最近 **30 天**，超期自动删。

## 4. 目录与文件

新增 `server/workflow-pipeline/subtask.js`：
- `findCodegenWorkflow({ workflowsDir })`：定位 `300_代码生成工作流`——优先顶层 `<workflowsDir>/300_...`，否则在二级 `<workflowsDir>/<工作流目录>/300_...`（新布局：挂在 `200_开发工作流` 下）。返回 `{ dir, parentDir, name }` 或 `null`。
- `createSubtaskWorkflow({ subtaskRoot, sourceWorkflowDir, repoId, us, docsDir, codeDir, base, now })`
  - 计算目标目录 `<subtaskRoot>/<repoId>/<safeUs(us)>/<stamp>_<hash>/`；
  - 递归复制 `sourceWorkflowDir`（`findCodegenWorkflow` 解析出的 `300_代码生成工作流`）下**全部文件**；
  - 删除复制来的 `100_*.md`，写入生成的 `100_任务提示词.md`；
  - 返回 `{ dir, workflowId }`（`workflowId` = 时间戳目录名）。
- `pruneSubtasks({ subtaskRoot, maxAgeDays = 30, now })`
  - 递归定位叶子快照目录（`<repoId>/<US>/<stamp>_<hash>`），`mtime` 早于 `now - maxAgeDays` 整目录删除；尽量清理空的上层目录。

安全细节：
- `us` 可能含 `/`（如 `F0003-x/US000003-y`），`safeUs` 把 `/`、`\` 及非法字符替换为 `_`，避免多级/穿越。
- `stamp` 用本地时间 `yyyyMMdd_HHmmss`；尾部 `<hash>` 取 `sha1(repoId + '|' + us + '|' + Date.now())` 前 6 位，避免同毫秒撞名。

## 5. 生成的提示词（`100_任务提示词.md`）

内容为固定文案 + 变量（中文，属工作流提示词数据，非 UI 文案，豁免 i18n 检查）：

```
# 本次任务

本次只处理下面这一个方案，禁止修改其它方案目录或无关代码。

- 方案目录：<docsDir>/<us>
- 文档仓：<docsDir>
- 代码仓：<codeDir>
- 基准分支：<base>

请先阅读方案目录下的 方案设计.md、验收清单.md（及其引用的文件），理解需求后再按后续步骤执行。
```

步骤顺序仍为 `100 → 200 → 300 → 400 → 500 → 600`；`run-workflow-steps.mjs --until=提交代码`
依旧在 `400_提交代码` 前停止（只跑 100/200/300 三步），语义不变。

## 6. 数据流

```
200 检查脚本 → POST /api/pipeline/run {id, us, head}
  ▼
mount.enqueueRun:
  1) createSubtaskWorkflow(...) 生成子工作流快照
  2) ensureCodegenTask(id, { ..., subtaskDir })  // codegen 任务带 subtaskDir
  3) scheduler.queue.enqueueTask(task)            // job 快照携带 subtaskDir
  4) writeOffset/commitOffset（不变）
  ▼
executor.runCodegen:
  c.subtaskDir 存在且其在盘 → --dir=<parent> --workflow=<basename>
  否则 findCodegenWorkflow(workflowsDir) → --dir=<300 的父目录> --workflow=<300 目录名>
  再否则 → --dir=workflowsDir --workflow=300_代码生成工作流（旧布局兜底）
  → 其余 AI 三步 + 确定性收尾不变
```

`workflowsDir` 即 `<数据目录>/workflows_timer`；`subtaskRoot = path.dirname(workflowsDir) + '/workflows_timer_subtask'`
（由 mount 传入的 `workflowsDir` 推导，避免写死路径）。

## 7. executor 修改（`executor.js`）

构造 `run-workflow-steps.mjs` 参数时：
- 有 `c.subtaskDir` 且在盘：
  - `--dir = path.dirname(subtaskDir)`
  - `--workflow = path.basename(subtaskDir)`
  - 不传 `--context`
- 否则（老任务 / 快照被清理）：用 `findCodegenWorkflow(workflowsDir)`：
  - 命中 → `--dir = parentDir`、`--workflow = name`、`--context = ctxText`
  - 未命中 → `--dir = workflowsDir`、`--workflow = 300_代码生成工作流`、`--context = ctxText`（旧布局兜底）
- 保留 `--until=提交代码`、`--us`、`--docs-dir`、`--code-dir`、`--agent-args`。

> `readWorkflowsDir(dir)` 把 `dir` 的直接子目录当工作流，故 `--dir` 传快照的父目录、`--workflow` 传快照目录名。

## 8. 失败 / 清理 / 并发

- 子工作流创建失败（拷贝/写盘异常）→ `enqueueRun` 返回 `{error:'subtask-create-failed'}`，**不入队、不写 offset**（脚本忽略该错误，下一轮重新检测）。
- 清理时机：每次 `enqueueRun` 结束时调用 `pruneSubtasks`（失败仅记日志，不影响入队）。
- 并发/去重：codegen 作业的 partition 按**代码仓路径**固定——`hashPartition(topic, 'repo:<path.resolve(codeDir) 规范化>', partitionCount)`，同一 `codeDir` 必落同一分区→串行（同仓不踩踏），不同 `codeDir` 通常不同分区→可并行；`uniqueKey=<规范化 docsDir>#<us>`，同一方案稳定一个 key，重复入队由 DB `uk_active` 去重（`/run` 返回 `deduped:true`）。快照目录天然按任务隔离。

## 9. 向后兼容 / 迁移

- 已有排队/运行中、无 `subtaskDir` 的 codegen 任务：executor 自动回退到全局 `300` + `--context`。
- 不迁移历史快照（此前无该目录）。
- 不改 `workflows_timer/300_代码生成工作流` 本体。

## 10. 测试计划

新增 `server/test/workflow-pipeline-subtask.test.js`：
- `createSubtaskWorkflow`：源目录含 `100/200/.../600` 时，产出目录含全部文件、`100_*` 被替换为 `100_任务提示词.md` 且内容含方案目录/文档仓/代码仓；`safeUs` 处理含 `/` 的 US。
- `pruneSubtasks`：构造 31 天前 / 1 天前的快照目录，断言仅删超期者、不影响新目录。
- `executor`：注入捕获 `spec` 的假 `runner`，断言有 `subtaskDir` 时参数为父目录 + 目录名且无 `--context`；无 `subtaskDir` 时回退到全局 300 + `--context`。

集成：dev 下配好仓，提交一个测试 US，验证 `workflows_timer_subtask/<repoId>/<US>/<stamp>_<hash>/` 生成、
队列出现 codegen、executor 用子工作流运行（`logs` 可见步骤名）。

收尾：`npm.cmd test`、`npm.cmd run typecheck`、`npm.cmd run check:i18n`。

## 11. 开放问题 / 备注

- 快照文件夹命名规则（`yyyyMMdd_HHmmss_<hash6>`）如后续要按“方案内序号”展示可再调。
- 30 天清理在每次入队时执行；若长期无入队，陈旧目录会滞留，可后续加每日清理任务（当前不做）。

## 12. 结构落位（实现补充）

`300_代码生成工作流` 移到 `200_开发工作流【Every：15s】/` 之下，作为开发工作流的子工作流模板：
- `findCodegenWorkflow` 兼容两种布局：顶层 `<workflowsDir>/300_...`（旧）与二级 `<workflowsDir>/<工作流>/300_...`（新）。
- `workflow-store.js` 的 `migrateOldLayout` / `writeAll` 保留「工作流目录下直接放 `.md` 的直接子目录」为子工作流模板，不再压平/删除；旧 4 级 `小组/阶段/*.md` 仍会压平。
- 运行期 `--dir` 传子工作流父目录、`--workflow` 传子目录名（`readWorkflowsDir(父目录)` 把直接子目录当工作流）。
- 已发布旧数据（顶层 `300`）无需迁移，`findCodegenWorkflow` 仍能命中；新装从 seed 得到嵌套布局。
