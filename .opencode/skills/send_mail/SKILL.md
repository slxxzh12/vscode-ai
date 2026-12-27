---
name: send_mail
description: 通过消息接入的邮件通道给当前用户发送邮件/文件，只需文件标题、文件正文和本地附件路径。当用户要求“把结果/文件/图片发邮件给我”“发送邮件/发送文件/附件”时使用。
---

# 通过邮件发送文件（send_mail）

## 适用场景

- 在消息接入（尤其是「邮件接入」）的会话里，需要把生成的文件、图片、长文或报告通过当前会话通道发给用户。
- 输入只有三样：**标题**（邮件主题）、**正文**（Markdown，邮件里渲染为 HTML）、**附件**（本地文件路径）。
- 收件人自动取当前会话来源（例如邮件接入里就是发件人邮箱），不需要也不能自行指定。

## 可执行步骤

1. 调用本 skill 目录下的脚本 `scripts/send.mjs`（自动读取会话环境变量，不要自己拼 token）：

```bash
# 发送标题 + 正文 + 一个本地附件
node "<skill目录>/scripts/send.mjs" --title "分析报告" --body "详见附件" --attachment "D:/path/report.pdf"

# 正文从文件读取，多个附件重复 --attachment
node "<skill目录>/scripts/send.mjs" --title "周报" --body-file report.md --attachment chart.png --attachment data.xlsx
```

2. 参数：
   - `--title <文本>` / `--subject <文本>`：邮件标题（主题）。
   - `--body <文本>` / `--body-file <文件>`：正文（Markdown；本地图片路径用 `![说明](图片绝对路径)` 会自动内嵌）。
   - `--attachment <本地路径>`：附件，可重复多次；相对路径按当前工作目录解析，提交时会转成绝对路径。
   - `--base <url>`、`--token <token>`：可选覆盖，默认读环境变量 `DEVFLOW_CHANNELS_API` / `DEVFLOW_CHANNEL_TOKEN`。

3. 接口：`POST /api/channels/agent/send`（仅本机 + 请求头 `X-DF-Channel-Token`），请求体：

```json
{ "title": "周报", "body": "正文内容", "attachments": ["D:/path/chart.png"] }
```

返回 `{ "ok": true, "channel": "email", "conversationId": "...", "attachments": 1 }`；错误码：`local-only`、`channel-token-required`、`bad-token`、`empty-message`、`channel-not-running`。

## 输出与检查

- 成功时 stdout 打印 JSON；确认返回 200 且 `ok: true` 后再向用户汇报已发送。
- 失败时按 stderr 的错误码说明原因；附件不存在/不是文件会在脚本侧直接报错。
- 不要打印或写入 `DEVFLOW_CHANNEL_TOKEN`。
