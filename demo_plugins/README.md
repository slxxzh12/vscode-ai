# demo_plugins

「AI 小工具」默认从这里读取插件（当前目录下的 `demo_plugins/`）。每个子目录是一个插件，必须包含 `manifest.json`。

`manifest.json` 字段：

- `name`：显示名称
- `description`：说明
- `workflow`：相对插件目录的提示词文件路径（如 `workflow.md`），作为 `opencode run <prompt>` 的内容
- `fields`：表单字段数组，每项 `{ key, label, type, required?, options?, default?, placeholder?, accept? }`，`type` 支持 `text / textarea / select / number / checkbox / date / color / password / email / url / tel / range / file`（`file` 可用 `accept` 限制后缀，上传后保存到 run 目录 `uploads/` 并写入 `input.json` 对应字段）
- `logo`：可选，插件目录下的图片文件名（png/jpg/jpeg/gif/webp/svg）

运行时会把插件目录复制到本次运行的临时目录，并写入 `input.json`（表单值）；提示词可读取当前目录的 `input.json`，产物写到 `output/`。

JS 动作插件（`type: "js-action"` + `entry: "default.mjs"`）：`default.mjs` 导出 `default async function handle(ctx)`，`ctx.body` 是表单值、`ctx.user` 是当前用户、`ctx.dataDir` 是插件专属数据目录（可在这里用 `node:sqlite` 建库，支持持久化数据库）、`ctx.outputDir` 是产物目录；返回值会按 `ui.result` 展示。示例见 `greetings/`（问候记录：写入并查询 SQLite）。

## 多文件工作流

`workflow` 可以指向一个「入口 Markdown」，把同一个工作流拆成多个子文件来描述。运行时会把**入口文件所在目录整体复制**到运行目录，因此入口里可以直接引用同目录下的子文件。

示例见 `fs-stats/`：

```
fs-stats/workflow/
  workflow.md        # 入口：按顺序串联下面的步骤
  01-count-js.md     # 第一步
  02-total-size.md   # 第二步
  samples/           # 示例数据
```

入口 `workflow.md` 里写明「读取并执行 01-count-js.md、再执行 02-total-size.md」，AI 会按顺序读取这些子文件完成任务。

## 消息通道 JS（代理 → 消息接入）

消息通道全部集中在 `demo_plugins/msg/`，**一个通道一个 JS 文件**（自动发现，无需额外清单或配置 helper）：

- `msg/interface.js`：消息通道接口（`MessageChannel` 基类），约定 `start/stop/send` 与入站/出站消息字段；新通道继承即可。
- `msg/dingtalk.js`：钉钉 Stream 通道单文件实现（继承 `MessageChannel`），包含收发实现、`resolveConfig` 配置解析（环境变量 > 界面配置 > 用户目录 `env/gitee-release.ini` 的 `[dingtalk]` 块；无配置默认不启用/不连接，界面开关或 ini `enabled=false` 可关闭）、后台定时器（`startWatch`，默认每 30 秒检查一次：发现配置齐全才建立 Stream 监听，配置失效自动断开；未配置则静默等待）以及 `meta` 界面字段/中英文案。
- **换成企业微信 / Telegram 等**：直接复制 `msg/dingtalk.js` 改名（如 `telegram.js`），改同一个文件里的 `id`、`meta`、`resolveConfig`、`start/send/stop` 即可；核心代码和前端无需改动，旧通道可在界面关闭或删除文件。
- 单文件导出：`id`、`implemented`、`meta`（`title`/`hint`/`fields` 支持 `{ 'zh-CN': ..., en: ... }`）、可选 `resolveConfig(...)`、`start`、`stop`、`send`。
- 核心通道代码（`server/channels/*`）与前端 `web/src/channels/*` 不包含任何钉钉绑定，界面由插件 `meta` 自动渲染。

## 写代码（`code-writer`：提交方案到代码流水线）

- 输入：方案 zip（可选）或 Gitee/GitHub/GitLab 合并请求链接（可选，两者至少一个）+ 完整 US 目录名（如 `US000123-20261230-名称`）+ DTS 单号。
- 流程：通过 `GET /api/pipeline/pipelines` 获取活动流水线的 `solutionDir` / `codeDir` / `verifyDir`；把方案写入 `solutionDir/<US>/`（zip 解压或从 MR 拉取变更文档）；再调用 `POST /api/pipeline/start-plan-task` 复制 `workflows` 里的开发工作流到任务工作目录（`<codeDir>/.devflow/workflows/`，已加入 `.git/info/exclude`）并在最前面追加 `001_任务提示词.md`，通过任务队列添加 AI 类任务执行（编码、编译、自验证、提交/推送/合并），最后等待并汇总结果。

## Review 评审意见插件（`reviewer`：Review 意见与冲突监控的数据来源）

- 目录：`demo_plugins/reviewer/`（按 `.mjs`/`.js`/`.cjs` 自动加载，`_` 开头忽略；按 `priority` 升序，支持可选 `match(ctx)`；第一个返回数组的插件生效）。
- 插件导出对象：`{ name?, priority?, match?(ctx), async list(ctx) }`，`list(ctx)` 返回评审意见数组，每项至少含：`mergeUrl`（合并请求链接）、`comment`（意见内容）、`file`（文件）、`line`（代码行），可附带 `id`/`author`/`createdAt`/`resolved`。
- `ctx` 由流水线注入：`mergeUrl / provider / host / protocol / owner / repo / repoPath / number / token / base / branch / fetch`；令牌只从 `env/` 或环境变量读取，禁止写死或回显。
- 默认实现 `demo_plugins/reviewer/default.mjs` 支持 Gitee / GitHub / GitLab 的 PR/MR 评审意见；换评审系统时复制本文件改写 `list(ctx)` 即可，核心代码无需改动。
- 流水线的「Review 意见与冲突监控」会调用该模块获取意见，并自动触发 AI 代码修复任务（改代码、自验证、提交并 push 回原源分支）。

## LLM 中转站代理转换（代理 → LLM 中转站）

- `demo_plugins/llm_proxy/default.mjs`：默认插件（最简模板），同时承载普通供应商转换钩子（`onRequest`/`onUpstream` 等）与 **JS代理供应商**（导出 `models(providerId)` 按类型分组的模型列表 + `endpoints` 模型接口列表 + `proxy(ctx)` 转发实现；只支持一个 JS 代理供应商，`ctx.providerId` 为该供应商 id，用 `ctx.forward(url, opts)` 流式转发上游）。用户可直接修改本文件后点击「重载插件」生效。
- JS代理供应商在「模型配置（本机）」里添加（只允许一个，可与普通 LLM 中转供应商共存），只需供应商 id/名称，不需要 baseURL/API Key；全部模型来自 `models(providerId)`（如 `{ chat: [...], embedding: [...] }`），网页按类型展示在 `endpoints` 的「类型/方法/路径/模型」表中，请求经过 `proxy(ctx)` 处理。
- 每个 `.mjs` 是一个中转插件：支持 `onRequest(ctx)`（改参数/路径/查询串/请求头）、`onUpstream(ctx)`（拿到 `ctx.upstreamKey` 后设置鉴权头或按上游微调）、`onCacheKey(ctx)`、`onResponse(ctx)`。
- 想换其他上游协议/厂商时，可直接仿照 `default.mjs` 复制并在 `demo_plugins/llm_proxy/` 下新增自己的 `.mjs` 实现，核心 `server/proxy/llm-proxy.js` 只负责鉴权、选上游、缓存与透传转发；所有代理公共代码统一在 `server/proxy/`，访问日志写到 `<端口数据目录>/logs/proxy-access.log`；用户数据目录 `downloads/relay-plugins/` 下的自定义插件也会一起加载。

## JS 邮件（发送邮件）

- 目录：`demo_plugins/email/`（按后缀 `.mjs`/`.js`/`.cjs` 自动加载，`_` 开头忽略；按 `priority` 升序、支持 `match(ctx)`）。在「消息接入 → 邮件接入」里打开「JS邮件」开关（配置项 `jsEmail: true`）后，所有发信都会先走这里，关闭时仍走原有默认发送。
- `demo_plugins/email/default.mjs`：默认模板。`send(ctx)` 收到 `to`（收件人）、`subject`（邮件标题）、`content`（文本/Markdown）、`html`（富文本 HTML）、`attachments`（附件）、`extra`、`config`（邮件通道配置）、`provider` 等；调用 `ctx.sendDefault({ to, subject, content, html, attachments })` 时使用现有默认邮件发送能力（SMTP 配置、Markdown/HTML 渲染、附件）发出，可覆盖任意字段。
- 修改 JS 后下一次发信自动生效；没有可用插件时自动回落到默认邮件发送。
- 邮件通道实现也在 `demo_plugins/email/`：`email.js`（邮件通道实现，`demo_plugins/msg/email.js` 仅作自动发现转发入口）、`common.js`（公共逻辑：配置解析/HTML 构建/附件与入站解析）、`qq.js`/`163.js`/`126.js`（服务商预设）、`welink_email.js`（WeLink 邮件发送）。JS 邮件只加载导出 `send` 且不是通道插件（无 `start`）的对象。

## WeLink 邮件发送渠道

- 「WeLink邮件」是「消息接入 → 邮件接入」中与 QQ/163/126/JS邮件 平级的页签；选中后邮件渠道自动启用并切换到 WeLink 发送（`sendVia: 'welink'`），页签内配置 `welinkCliPath`（留空使用 WeLink 渠道配置/`DEVFLOW_WELINK_CLI_PATH`/ini 的 `cli_path`，默认 `welink-cli`）。
- 发送实现位于 `demo_plugins/email/welink_email.js`：`welink-cli mail send --to "<收件人>" --subject "<标题>" --body "<内容>" [--attachment "<附件路径>" ...]`；无需 SMTP 授权码，仍可同时配置邮箱授权码用于 IMAP 收信。

## WeLink 群消息（welink-cli）登录

- 打开「消息接入 → WeLink 群消息」或点击「接口测试」时会调用 `welink-cli auth status`；未登录会拉起 `welink-cli auth login` 并弹出登录框，展示命令输出中的二维码（文本块）、登录链接与「请手动在命令行执行 `welink-cli auth login` 后扫码」的兜底提示（支持一键复制命令）。
- 二维码无法在网页解析/显示时，登录框会引导用户在命令行手动执行 `welink-cli auth login` 并用 WeLink 扫码；页面会轮询登录状态，扫码成功后自动关闭登录框并开始拉取群消息。
