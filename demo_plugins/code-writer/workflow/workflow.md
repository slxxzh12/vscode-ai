# 写代码：提交方案文档、发起合并并构建代码生成任务

本工作流按当前活动流水线把方案文档写入方案目录，提交到登录用户工号分支并
发起合并请求（MR/PR），随后根据文档创建代码生成任务（可通过 `scheduledAt` 定时执行）。

## 输入（当前目录 `input.json`）

- `planZip`：上传的方案 zip（相对路径，可为空）
- `mergeUrl`：Gitee / GitHub / GitLab 合并请求（MR/PR）链接（可为空；支持文档仓 MR 或代码仓 MR）
- `us`：完整 US 目录名（如 `US000123-20261230-名称`；方案 zip / 文档仓 MR 必填，代码仓 MR 可留空）
- `dts`：DTS 单号（方案 zip / 文档仓 MR 必填，代码仓 MR 可留空）
- `scheduledAt`：定时执行时间（可选，如 `2026-12-30 22:00`，留空则立即执行）
- 环境变量 `DEVFLOW_API_BASE`：DevFlow 服务地址（由站点注入）
- 环境变量 `DEVFLOW_USER_EMPLOYEE_ID`：当前登录用户工号（由站点注入，用于分支名 `feature/<工号>`）

## 执行步骤

1. 校验：`planZip` 与 `mergeUrl` 至少填一个；登录工号必填。缺失时在 `output/report.md` 说明并结束。
2. 调 `GET ${DEVFLOW_API_BASE}/api/pipeline/pipelines` 获取当前活动流水线（`activeId` 对应项），
   记录 `id`、`solutionDir`（方案目录）、`codeDir`（代码仓）、`verifyDir`（验证文档目录）及配置的目标分支。
3. 处理来源：
   - 有 `planZip`（需 `us`、`dts`）：把方案写入方案目录，后续走第 4～5 步。
   - 否则（`mergeUrl`）：调 `POST /api/pipeline/upload-plan-url`，JSON `{ "id", "us", "dts", "url": "<mergeUrl>" }`；
     服务端按 MR 所在仓库返回 `kind`：
     - `kind === "docs"`（文档仓 MR，需 `us`、`dts`）：服务端把方案文档写入 `solutionDir/<us>/`，后续走第 4～5 步；
     - `kind === "code"`（代码仓 MR，`us`/`dts` 可空）：跳过方案提交（不调 `commit-plan`），直接进入第 5 步并带上 `mergeUrl`。
4. 提交到登录工号分支并发起合并请求（仅方案 zip / 文档仓 MR）：`POST /api/pipeline/commit-plan`，
   JSON `{ "id", "us", "branchUser": "<登录工号>" }`；
   服务端在文档仓创建/更新 `feature/<工号>` 分支，提交方案文档并推送，然后发起到基准分支的合并请求（MR/PR）。
5. 自动构建代码生成任务：`POST /api/pipeline/start-plan-task`，
   JSON `{ "id", "us", "dts", "branchUser": "<登录工号>", "mergeUrl": "<代码仓 MR 时传>", "kind": "code", "scheduledAt": "<可选定时时间>" }`；
   代码仓 MR 时带上 `mergeUrl`（`kind:"code"` 可选），服务端下载变更文件差异到代码生成任务的工作流目录 `mr-diff/`，
   复制 `workflows` 里的开发工作流到任务工作目录下的新目录、在开头追加任务提示词，
   并通过任务队列添加 AI 类任务：
   - 未填 `scheduledAt`：立即执行（`manualRun`）；
   - 填了未来的 `scheduledAt`：作为定时任务（`timerAt`）延迟到该时间自动开始执行。
6. 等待结果：立即执行时轮询 `GET /api/scheduler/jobs/<jobId>`，直到 `job.status` 为 `1`（成功）或 `2`（失败）
   （`0` 排队 / `3` 调度中 / `4` 待审 继续等待），记录 `job.status`、`job.result` 与错误信息；
   定时执行时只记录 `taskId` 与定时时间。
7. 把过程与结果写入 `output/report.md`（文档目录、方案目录、代码仓、验证目录、US、DTS、工号、分支、合并请求链接、来源与 MR 类型、taskId、jobId、定时时间、结果状态）。

当前目录已提供 `submit.mjs`：直接执行 `node submit.mjs` 即可完成第 2～7 步并在标准输出打印结果；
若当前环境没有 `node`，按上面接口用 curl 或任意 HTTP 工具逐步调用完成。
