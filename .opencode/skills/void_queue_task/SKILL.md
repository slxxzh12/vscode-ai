---
name: void_queue_task
description: 在运行中的 AI 作业里往「定时任务/任务队列」添加任务（一次性排队执行或创建周期/延时定时任务）。当用户要求“把这个加到任务队列/定时任务/稍后执行/用 skill 排个任务”时使用。
---

# 往任务队列添加任务（void_queue_task）

## 适用场景

- AI 正在执行某个定时任务/队列作业（进程中已有 `DEVFLOW_JOB_ID`、`DEVFLOW_JOB_TOKEN`、`DEVFLOW_JOB_CALLBACK`）。
- 需要把分析结果、后续步骤或用户指令变成新的任务：立即排队执行，或创建周期/延时的定时任务。

> 仅能在运行中的作业里使用：接口只接受本机请求，并校验当前作业的 `DEVFLOW_JOB_TOKEN`。

## 可执行步骤

1. 调用本 skill 目录下的脚本 `scripts/queue-add.mjs`（直接提交，不要自己拼 token）：

```bash
# 一次性 AI 任务：立即入队执行
node "<skill目录>/scripts/queue-add.mjs" --name "生成周报" --prompt "根据最近提交生成周报" --once --run

# 定时 AI 任务：每 2 小时执行一次（不传 --run，由调度引擎按周期触发）
node "<skill目录>/scripts/queue-add.mjs" --name "每2小时检查" --prompt-file plan.md --every 2 hour

# 每天 09:30 执行
node "<skill目录>/scripts/queue-add.mjs" --name "每日巡检" --command-name review --daily 09:30

# shell 任务：命令输出再交给 AI
node "<skill目录>/scripts/queue-add.mjs" --name "拉取代码" --shell "git pull" --once --run

# 任意任务类型（ai/shell/docs/codegen/init）原样提交
node "<skill目录>/scripts/queue-add.mjs" --json-file task.json
```

2. 常用参数：
   - `--name <名称>`：任务名（缺省取提示词首行）。
   - `--prompt <文本>` / `--prompt-file <文件>`：AI 提示词（source=prompt）。
   - `--command-name <命令名>`：引用已有 AI 命令（source=command）。
   - `--shell <命令>`：shell 任务（含后续 AI 喂入）。
   - `--type <类型>`：显式指定 `ai|shell|docs|codegen|init`。
   - `--json '<json>'` / `--json-file <文件>`：完整任务 body（与 `/api/scheduler/tasks` 同结构，额外支持 `run`）。
   - `--once`：一次性任务（默认 enabled=false，配合 `--run` 立即执行）。
   - `--run`：创建后立即入队执行。
   - `--every <数量> <second|minute|hour|day>`、`--daily <HH:MM>`、`--schedule '<json>'`：调度策略。
   - `--cwd <目录>`、`--job-id`、`--token`、`--base`：可选覆盖（一般无需传，自动读环境变量）。

3. 接口：`POST /api/scheduler/agent/tasks`（本机 + 请求头 `X-DF-Job-Id`、`X-DF-Job-Token`），返回 `{ task, job? }`；错误码：`local-only`、`job-token-required`、`bad-job-token`、`bad-body`，任务校验失败返回 400 + `error`。

## 输出与检查

- 脚本成功时 stdout 打印 JSON（含 `task.id`，带 `--run` 时含 `job.jobId`）。
- 确认返回 200 后再向用户汇报任务名与任务 ID；失败时按 stderr 的错误码说明原因。
- 不要打印或写入 `DEVFLOW_JOB_TOKEN`。
