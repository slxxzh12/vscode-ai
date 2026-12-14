# workflows_timer 代码生成流水线设计（改造老流水线）

日期：2026-12-14
状态：设计已确认，待写实现计划

## 1. 背景

现有「代码生成流水线」由 `server/pipeline/*`（`us-dev` + `us-runner` + `auto_docs_update`）驱动：每 1 分钟拉文档仓、扫 US、对每个 US 逐步调用 AI、再确定性测/构建/提交/Push/PR/合并。另有一套较新的 `workflows_timer`：`【Every/Daily/Weekly/Monthly】` 工作流会被同步成调度任务，`300_代码生成工作流` + `run-workflow-steps.mjs` 能把一组提示词按序交给 agent。

本设计**只保留一套流水线**：把老的 `us-dev` 执行引擎整体改造掉，检测/状态/调度做成 workflows_timer 原生，`300_代码生成工作流` 负责 AI 步骤，提交/Push/合并仍复用底层 git（`us-git`/`us-merge`）。触发由 `200` 检查工作流（每 15 秒）驱动，UI 复用现有「代码生成流水线」页签。

## 2. 目标

- 单一流水线，workflows_timer 原生（`200` 检查 → 每 US 作业 → `300` 前三步 AI → 确定性收尾）。
- 检测、状态、派发、执行全部落在新模块 `server/workflow-pipeline/`；只 `import` 复用底层 git（`us-git.js`、`us-merge.js`、`git-log.js`）。
- 每个 US 一条 `codegen` 队列作业，复用调度队列的日志/重试/串行能力。
- 现有前端「代码生成流水线」页签（`/api/pipeline/*`）路由契约不变，后端换新实现。
- 多代码仓注册表（`pipelines.json`）与页签保留。

## 3. 非目标

- 不保留老 `us-dev` / `auto_docs_update` 编码执行路径。
- 不做「两套并存」；老执行引擎直接移除，不做灰度开关。
- 不自动无限重试；失败人工「重试」。
- 提交/Push/合并仍**不自动绕过**远端保护规则；`autoMerge` 关闭时只发起 PR。

## 4. 关键决策（来自需求确认）

1. 方向：**只保留一套，改造老流水线**（非新增并存）。
2. 仓来源：复用设置里**当前选中的**文档仓/代码仓（`docUpdateStore`）与多仓注册表。
3. 检测：**Git offset**（`.devflow-offset`），**每个 US 一个独立作业**。
4. 改造边界：`us-dev` 整体去掉，检测/状态做成 workflows_timer 原生；**只复用底层 git commit/merge 命令**。
5. 收尾：AI 只跑 `300` 前 3 步（读取需求 / 编码 / 自验证），提交 / Push / 合并由**服务端确定性执行**（复用 `us-git`/`us-merge`）。
6. 触发：由 `200_开发工作流【Every：15s】` 驱动，**检查 + 加任务逻辑做成随附脚本**，服务端只暴露「加任务 API」；检测在脚本内做。
7. UI：复用现有「代码生成流水线」页签。

## 5. 总体架构与数据流

```
200_开发工作流【Every：15s】(type=shell, noAi, 跑随附 .js)
  │ 逐仓 git pull --ff-only → 读 .devflow-offset → git log base..HEAD → 变更 US
  ▼
POST /api/pipeline/run {id, us, head}     ← 服务端“加任务 API”
  │ uniqueKey=`<docsDir>#<us>` 去重；写 .devflow-offset=head
  ▼
调度队列 codegen 作业（每仓串行）→ server/workflow-pipeline/executor.js
  ├─（可选）doc-gate 校验 pregate.json
  ├─ run-workflow-steps.mjs 跑 300 前 3 步（--until=提交代码，注入方案/文档仓/代码仓上下文）
  ├─ 确定性收尾：prepareWorkOnBase → commitAll → pushToUserBranch → mergeUsBranch
  └─ 写 state + void.done
  ▼
「代码生成流水线」页签（/api/pipeline/*）展示列表/状态/日志；「定时任务/任务队列」看作业
```

## 6. 模块与文件布局

**新增** `server/workflow-pipeline/`：
- `index.js` — 装配：`mount` + `executor` + `state`/`detect` 工厂。
- `detect.js` — offset 读取/写入/提交、`docHead`、`changedUsSince`；名称/路径解析复用 `us-detect.js`（`US_RE`/`FEATURE_RE`/`listUsDirs`/`usRefOfPath`）；统一用 `../git-log.js` 的 `runGitRaw`，不依赖 `us-doc-git`/`us-monitor-state`。
- `state.js` — 每仓一份状态：`<数据目录>/pipeline-wt/state-<repoId>.json`；`selectPending`/`markInterrupted`/`resetBaseline` 语义照搬旧版。
- `executor.js` — 单 US 执行：gate → 作者/分支用户 → AI 三步 → 确定性收尾 → 回写。
- `mount.js` — `/api/pipeline/*` 路由（契约见第 10 节）。

**保留复用（不改或小改）**：
- `server/pipeline/us-git.js`（commit/push/分支全部导出）
- `server/pipeline/us-merge.js`（PR/合并）
- `server/git-log.js`（`runGitRaw`）
- `server/run-workflow-steps.mjs`（新增 `--until` / `--context` / `--us`）
- `server/workflow-store.js`、`server/doc-defaults.js`、`server/docs-agents.js`、`server/pipeline/code-repo-fetch.js`、`server/pipeline/doc-gate.js`（校验，可选）
- `server/pipeline/us-detect.js`（纯名称/路径解析 `US_RE`/`FEATURE_RE`/`listUsDirs`/`usRefOfPath`；`server/doc-stats.js` 也依赖，保留复用）
- `server/pipeline/pipeline-store.js`（`pipelines.json` 多仓注册表；移除对 `us-state` 的依赖，state 改由新模块拥有）
- 调度 store/queue/engine/consumer/worker/report

**删除**：`server/pipeline/us-dev.js`、`us-prompt.js`、`us-state.js`、`us-runner.js`、`us-doc-git.js`、`us-monitor-state.js`、`solution-watch.js`、`pipeline-mount.js`、`us-commands.js`、`us-exec.js`（后三者仅被 `us-runner`/`us-dev`/旧 mount 使用）；`server/index.js` 的 `usDevFor`/`usDevCache` 与 `auto_docs_update` 编码执行路径。对应旧单测（`us-dev*.test`、`us-prompt.test`、`us-runner.test`、`us-detect-state.test`、`us-monitor-*.test`、`solution-watch.test`、`pipeline-mount.test` 等）一并删除/改造。

**调度**：队列新增 `codegen` 任务类型分支，consumer 调 `executor`（不在作业内再嵌套入队 AI 任务）。

**触发改造**：`workflow-timer-sync` 对「带 bundled `.js` 的检查类工作流」生成 `type=shell, noAi` 任务直接跑脚本（不再让 AI 读 `.md`）。

## 7. 检测机制（脚本内）

`200` 随附脚本 `100_检查并加任务.js` 重写，用原生 `git`：

1. `GET /api/pipeline/pipelines` 拿各仓 `{id, docsDir, codeDir}`（无注册表时回落到 `GET /api/pipeline/config` 的选中目录）。
2. 每仓：`git -C <docsDir> pull --ff-only`。
3. 读 `.devflow-offset`（缺失回落 `.devflow-monitor.json` 的 `lastCommit`）。
4. `git -C <docsDir> rev-parse HEAD` 得 `head`。
5. 首次无 offset：`POST /api/pipeline/run {id, head, baseline=true}`（写 offset、不跑），结束。
6. `git -C <docsDir> log --reverse --relative --name-only --pretty=format:__C__ <base>..HEAD -- .` 解析变更文件 → 提取 US 引用（`US\d{6}-*`、`F\d{4}-*/US*`），跳过 `void.done`、`doc-gate-failed.json`，只留仍存在的目录。
7. 每个 US：`POST /api/pipeline/run {id, us, head}`。

兜底：git 不可用/offset 非法时，回落到 `revs` 扫描（每 US 的 `git log -1 --format=%H` 与 state.revs 比对），语义同旧版。

## 8. 状态模型

`<数据目录>/pipeline-wt/state-<repoId>.json`：

```json
{
  "solutionDir": "<文档仓>",
  "baseline": ["US000001-20260801-xxx"],
  "revs": { "US000001-20260801-xxx": "<docCommit>" },
  "items": {
    "US000002-20260802-yyy": {
      "status": "success",
      "attempts": 1,
      "lastJobId": "j_xxx",
      "branch": "feature/<user>",
      "commit": "<sha>",
      "prUrl": "https://<host>/.../pulls/1",
      "mergeStatus": "opened|merged",
      "mergeProvider": "gitee",
      "error": null,
      "gateBlocked": false,
      "docRev": "<docCommit>",
      "docAuthor": "<name>",
      "lastRunAt": 0,
      "finishedAt": 0
    }
  }
}
```

规则：
- 首次接管或 `solutionDir` 变化 → `resetBaseline`，不补跑历史 US。
- 扫描时把卡在 `running` 的置 `failed/interrupted`。
- 已处理但文档内容变更（`revs` 变化）→ 重新置 `pending`。

## 9. 每 US 执行（`executor.js`）

1. 去重：该 US 已有排队/运行作业（`uniqueKey=<docsDir>#<us>`）→ 跳过。
2. （可选，`config.gateCheck`）`doc-gate.validatePregate(usDir)`：不过 → 写 `doc-gate-failed.json` + 提交（best-effort）+ 标记 `failed/gateBlocked`，不推进 offset。
3. 文档提交人：`docAuthorOf`（`git log -1 --format=%an%x01%ae -- <us>`）→ `resolveBranchUser`（复用协作成员工号映射）。
4. `us-git.prepareWorkOnBase(codeDir, {base})` → fetch + 切基准分支 + ff-only + 工作区干净。
5. AI 三步：`node run-workflow-steps.mjs --dir=<workflows> --workflow=300_代码生成工作流 --until=提交代码 --us=<us> --docs-dir=<docsDir> --code-dir=<codeDir> --context="<方案/文档仓/代码仓>"`，stdout 落作业日志；任一失败 → 作业失败。
6. 确定性收尾：
   - `us-git.commitAll(codeDir, msg)`（中文 Conventional，scope 取 US 前缀）。
   - `us-git.pushToUserBranch(codeDir, workBranch, branchUser)` → `origin/feature/<user>`。
   - `us-merge.mergeUsBranch({codeDir, branch, us, base, autoMerge})`：`autoMerge=false` 只发 PR（`opened`）；`true` 合并（`merged`）。
7. 回写 state 项 + 写 `void.done`（进度标记，Properties）。
8. 失败不回滚 offset、不自动重跑；UI 重试 = 置 `pending` + 再入队。

## 10. 触发与加任务 API

- `POST /api/pipeline/run`：入参 `{id, us, head, baseline?}`。
  - `baseline=true`：仅把 `head` 写 `.devflow-offset` 并提交，返回 ok。
  - 否则：`uniqueKey=<docsDir>#<us>` 入队 `codegen` 作业；入队后写并提交 `.devflow-offset=head`；同仓作业按 repoId 分同一 partition/仓锁 → **串行**。
- `200_开发工作流【Every：15s】`：`workflow-timer-sync` 生成 `type=shell, noAi` 任务，command 跑重写后的 `100_检查并加任务.js`。

## 11. UI 衔接（路由契约不变）

`mount.js` 实现下列端点，前端 `web/src/pipeline.ts`、`CodeStats.vue`、`AutoCommitTasks.vue`、`JobsView.vue`、`docDefaults.ts` 基本不改：

- `GET/POST /api/pipeline/config` — `autoDev/autoMerge/baseBranch/agent/workflow/deliveryFrom/gateCheck`。
- `GET /api/pipeline/state` — 新 state store，字段同上。
- `GET /api/pipeline/watch` — 反映该仓监控状态：`{running:<config.watch && config.autoDev>, lastScanAt, pending, solutionDir, error}`（无服务端 `setInterval`）。
- `POST /api/pipeline/watch {enabled}` — 开/关该仓 `config.watch`（全局 `200` 检查任务常驻，脚本按各仓 `config.watch` 过滤）。
- `POST /api/pipeline/retry {us}` — 置 pending + 入队。
- `GET /api/pipeline/logs?jobId&us&file` — 读 `codegen` 作业日志。
- `GET/POST /api/pipeline/pipelines*`、`/active`、`/defaults`、`/code-repo/fetch` — 保留。
- **`/api/pipeline/prompt*` 作废**（`300` 工作流自带提示词）；UI 的「自定义模板」区移除，改引导去工作流编辑器改 `300`。

多仓：`200` 脚本先取注册表，逐仓检测、逐 US `run`；UI 多仓页签不动。

## 12. 错误 / 重试 / 日志 / 并发

- 每个 `codegen` 作业日志 = `run-workflow-steps` 的 stdout（AI 三步 + 收尾），复用调度作业日志/重试。
- offset 在**入队时**写，失败不回滚、不自动重跑；UI 重试人工触发。
- 同仓 `codegen` 串行（partition/仓锁），避免同工作区并发 checkout（`dirty-worktree`）。
- 启动/扫描把卡住的 `running` 标 `interrupted`。
- 作业 `maxRunMilliSecond` 默认 60 分钟；单步 agent 有 spawn 超时。
- 检测前文档仓 `git pull --ff-only`；代码仓由 `prepareWorkOnBase` 自己 fetch/merge。

## 13. i18n / 迁移 / 打包

- 新增用户可见文案在 `shared/i18n/{zh-CN,en}.js` 成对补齐；脚本 `console` 日志豁免；提交前 `npm.cmd run check:i18n`。
- 沿用 `.devflow-offset` 语义，升级后从旧 offset 续跑，已处理方案不重跑；旧 `pipeline/us-state.json` 不迁，新 state 初始化成基线，首扫不补跑历史。
- 新模块在 `server/` 下随包带出；确认 `run-workflow-steps.mjs` 与 `.opencode/workflows_timer` 仍被打包脚本带上。

## 14. 测试计划

- 单测：`detect`（offset diff 解析 / US_RE / 跳过标记 / baseline）、`state`（`selectPending`/`markInterrupted`/`resetBaseline`）、`executor`（收尾用 mock `git`/`merge`）、`run-workflow-steps --until/--context`、`workflow-timer-sync` 生成 `shell,noAi`。
- 集成：`mount` 路由契约（改造现有 pipeline http 测试）、队列 `codegen` 分支。
- 收尾跑 `npm.cmd test` + `npm.cmd run typecheck` + `npm.cmd run check:i18n`。

## 15. 风险与开放问题

- 多仓由单个 `200` 任务遍历，任务耗时随仓数增长。
- 同仓必须串行；跨仓可并行。
- 文档仓首次无 offset 时先建基线、首扫不补跑。
- 是否保留 `doc-gate` 服务端校验（默认保留、可关）；关闭则完全依赖 `300` 工作流提示词。
- `--until` 依赖 `300` 工作流步骤名「提交代码」稳定；改名需同步。
