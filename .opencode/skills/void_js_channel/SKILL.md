---
name: void_js_channel
description: 通过本机 JS 接口通道下发指令给 DevFlow 默认 Agent（使用当前默认 Agent 与默认工作目录），并按固定 JSON 格式返回结果。当需要让默认 Agent 回答问题、执行指令并拿结构化结果时使用。
---

# 本机 JS 接口通道（void_js_channel）

## 适用场景

- 想通过本机接口把一条指令/问题交给 DevFlow 当前默认 Agent（默认启动 Agent + 消息接入里的默认工作目录）处理。
- 需要拿到固定格式的 JSON 结果：`{"status":"ok|failed","reply":"..."}`。

> 通道在「消息接入」里是 `js`（默认已连通、无需配置）。接口仅接受本机访问。

## 可执行步骤

1. 调用本 skill 目录下的脚本 `scripts/request.mjs`：

```bash
# 直接提问
node "<skill目录>/scripts/request.mjs" --text "当前工作目录是什么？"

# 从文件读取提示词
node "<skill目录>/scripts/request.mjs" --prompt-file question.md

# 指定会话 / 用户 / 服务地址（可选）
node "<skill目录>/scripts/request.mjs" --text "..." --conversation-id js-default --user-id js-local --base http://127.0.0.1:33333
```

2. 常用参数：
   - `--text <文本>` / `--prompt <文本>` / `--prompt-file <文件>`：要发送的指令或问题。
   - `--user-id <ID>`（默认 `js-local`）、`--conversation-id <ID>`（默认 `js-default`）：会话标识；同一 `conversationId` 复用会话。
   - `--base <url>`：服务地址；缺省依次取 `DEVFLOW_CHANNELS_API`、`DEVFLOW_JS_CHANNEL_BASE`、仓库 `data/port.txt`、`DEVFLOW_PORT`、`http://127.0.0.1:22222`。
   - `--timeout-ms <毫秒>`：请求超时（默认 30 分钟）。

3. 接口：`POST /api/channels/js/message`（仅本机），请求体 `{ "text": "...", "userId": "js-local", "conversationId": "js-default" }`，返回固定 JSON：

```json
{ "status": "ok", "reply": "给用户的最终回复" }
```

4. 也可以直接在「消息接入 → JS 接口接入」页签下方的测试对话框发送指令（效果相同）。

## JS 接口直接添加 AI 任务

「JS 接口接入」入口用于添加 AI 任务（可指定工作目录与要实现的功能），接口仅本机可调用：

- `POST /api/channels/js/task`，请求体：

```json
{ "prompt": "要实现的功能描述", "workDir": "工作目录路径", "name": "可选任务名称", "run": true }
```

- 返回固定 JSON：`{ "status": "ok|failed", "reply": "...", "task": { "id": "...", "name": "..." }, "job": { "jobId": "..." } }`
  - `prompt` 必填（要实现的功能，作为 AI 任务提示词）；`workDir` 缺省时用「消息接入」里的默认工作目录，目录不存在会返回 `failed`。
  - 默认创建一次性 AI 任务并立即入队执行；`run:false` 只创建不执行；`once:false` 可配合 `schedule` 创建周期任务。
  - 不同 `workDir` 使用不同 traceId，会启动不同 Agent 会话；同一工作目录复用会话。
- `GET /api/channels/js/tasks`：列出调度任务（含最近作业状态），供「JS 接口接入」页签任务列表展示。
- 页面：在「消息接入 → JS 接口接入」页签的「任务」区块填写工作目录与要实现的功能即可添加任务；点击任务可直接跳「定时任务 → 任务队列」查看/进入工作流。

## 往任务队列添加任务

本通道也可以配合任务队列（定时任务/一次性任务）使用，入口如下：

- Skill：`.opencode/skills/void_queue_task/SKILL.md`，脚本：`node .opencode/skills/void_queue_task/scripts/queue-add.mjs --prompt "写一份周报" --once --run`（适用于已注入 `DEVFLOW_JOB_ID` / `DEVFLOW_JOB_TOKEN` / `DEVFLOW_JOB_CALLBACK` 的调度作业）。
- 在消息接入的会话里，环境变量已注入 `DEVFLOW_CHANNELS_API` 与 `DEVFLOW_CHANNEL_TOKEN`，也可以直接调用 `node server/channels/queue-cli.mjs --prompt "写一份周报" --once --run`（或 `--every 2 hour` / `--daily 09:30`）。
- 聊天指令：直接发 `/task <提示词>`（一次性立即执行）、`/cron every 30m <提示词>`、`/cron daily 09:30 <提示词>`。
- 页面：顶栏「定时任务」页可直接新建 AI/Shell 任务并查看任务队列。

> 界面上「消息接入 → JS 接口接入」页签给出了调用说明（Markdown）与以上 skill 的路径提示。

## 输出与检查

- 脚本把固定 JSON 原样打印到 stdout；`status=failed` 或 HTTP 错误时退出码为 1。
- 回答由 Agent 生成，可能耗时较长；不要在请求未完成时重复发送同一条指令。
- 回复内容的业务字段在 `reply` 文本里；如需要结构化数据，请在指令里明确要求 Agent 在 `reply` 中给出 JSON。
