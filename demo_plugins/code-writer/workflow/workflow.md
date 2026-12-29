# 写代码：上传方案到流水线并启动开发工作流

本工作流不重复实现开发步骤：由代码流水线调用 `workflows` 里的开发工作流，复制一份到工作目录、
在最前面追加任务提示词后，通过任务队列添加 AI 类任务执行（包含编码、编译、开发自验证、提交/推送/合并）。

## 输入（当前目录 `input.json`）

- `planZip`：上传的方案 zip（相对路径，可为空）
- `mergeUrl`：Gitee / GitHub / GitLab 合并请求（MR/PR）链接（可为空）
- `us`：完整 US 目录名（如 `US000123-20261230-名称`，必填）
- `dts`：DTS 单号（必填）
- 环境变量 `DEVFLOW_API_BASE`：DevFlow 服务地址（由站点注入）

## 执行步骤

1. 校验：`planZip` 与 `mergeUrl` 至少填一个；`us`、`dts` 必填。缺失时在 `output/report.md` 说明并结束。
2. 调 `GET ${DEVFLOW_API_BASE}/api/pipeline/pipelines` 获取当前活动流水线（`activeId` 对应项），
   记录 `id`、`solutionDir`（方案目录）、`codeDir`（代码仓）、`verifyDir`（验证文档目录）。
3. 把方案写入流水线方案目录 `solutionDir/<us>/`：
   - 有 `planZip`：`POST /api/pipeline/upload-plan?id=<id>&us=<us>&dts=<dts>`，
     `Content-Type: application/zip`，请求体为 zip 文件内容；
   - 否则：`POST /api/pipeline/upload-plan-url`，JSON `{ "id", "us", "dts", "url": "<mergeUrl>" }`，
     由服务端从 MR/PR 获取变更的方案文档并写入。
4. 启动开发工作流：`POST /api/pipeline/start-plan-task`，JSON `{ "id", "us", "dts" }`。
   服务端会复制 `workflows` 里的开发工作流到工作目录下的新目录、在开头追加任务提示词，
   并通过任务队列添加 AI 类任务立即执行，返回 `taskId`、`jobId`。
5. 等待结果：轮询 `GET /api/scheduler/jobs/<jobId>`，直到 `job.status` 为 `1`（成功）或 `2`（失败）
   （`0` 排队 / `3` 调度中 / `4` 待审 继续等待），记录 `job.status`、`job.result` 与错误信息。
6. 把过程与结果写入 `output/report.md`（方案目录、代码仓、验证目录、US、DTS、taskId、jobId、结果状态）。

当前目录已提供 `submit.mjs`：直接执行 `node submit.mjs` 即可完成第 2～6 步并在标准输出打印结果；
若当前环境没有 `node`，按上面接口用 curl 或任意 HTTP 工具逐步调用完成。
