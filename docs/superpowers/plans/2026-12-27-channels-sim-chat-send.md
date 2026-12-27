# Channels 测试聊天区改造（大输入框 + 看回答后发钉钉群 + 可靠性修复）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把「代码统计 → 手机编程 → 钉钉 Stream 接入」页签底部的界面测试聊天区改成大输入框、自动选最近群、先看回答再手动发送到钉钉群（可选自动发送），并修掉默认 Agent 不存在与首次提示词丢失的问题。

**Architecture:** 前端 ChannelsView 只改 sim 区交互与状态；后端新增仅本机 `POST /api/channels/send` 复用通道 adapter 发送任意文本并返回明确成功/失败；会话记录补充 `simulated` 标记用于排除测试会话；core 增加 Agent 可用性回退与 TUI 就绪等待。

**Tech Stack:** Node ESM + node:test（server）、Vue 3 + Element Plus + TypeScript（web）、shared/i18n（zh-CN/en）。

---

### Task 1: 后端发送接口与 sendRaw 返回值

**Files:**
- Modify: `server/channels/core.js`（sendRaw 返回结果对象；新增 sendMessage；api 暴露 sendMessage）
- Modify: `server/channels/mount.js`（新增 POST /api/channels/send，仅 loopback）
- Test: `server/test/channels-mount.test.js`、`server/test/channels-core.test.js`

- [ ] 写失败测试：mount `/api/channels/send` 调用 `channels.sendMessage` 并返回 `{ok:true}`；非 loopback 403；缺字段 400；`sendMessage` 返回 error 时映射状态码。
- [ ] 写失败测试：core `sendMessage` 在适配器运行时把文本发到指定 conversationId（dingtalk extra.conversationType='2'），未运行时返回 `channel-not-running`。
- [ ] 改 `sendRaw` 返回 `{ok,sent,failed,error}`（保留原有 sink/noForward 行为），新增 `sendMessage({channel,conversationId,userId,text})`，挂到 `api`。
- [ ] mount 新增路由并做参数校验与状态码映射。
- [ ] 运行 `node --test "server/test/channels-mount.test.js" "server/test/channels-core.test.js"`。

### Task 2: 测试会话 simulated 标记与 publicConfig 字段

**Files:**
- Modify: `server/channels/store.js`（normalizeConversationSession 保留 simulated）
- Modify: `server/channels/core.js`（ensureConversationSession 写入 simulated；publicConfig 输出 name/simulated）
- Test: `server/test/channels-core.test.js`

- [ ] 写失败测试：模拟消息创建的会话记录带 `simulated:true`，真实消息不带；`publicConfig().conversationSessions` 暴露 `name` 与 `simulated`。
- [ ] 实现 store/core 改动。
- [ ] 运行 channels-core 测试。

### Task 3: Agent 可用性回退与 TUI 首次就绪等待

**Files:**
- Create: `server/agent-availability.js`
- Create: `server/test/agent-availability.test.js`
- Modify: `server/channels/core.js`

- [ ] 写测试：`isCommandAvailable` 能找到测试目录里的可执行命令、找不到缺失命令；`pickUsableAgent` 默认不可用时优先回退 opencode，再回退列表首个可用。
- [ ] 写测试（core）：默认 Agent cmd 不存在时回退到可用 Agent 并写 warning 日志。
- [ ] 实现 `server/agent-availability.js`（按 PATH/PATHEXT 查找，Windows 支持 .exe/.cmd/.bat；可注入 env/platform）。
- [ ] core：`resolveUsableAgent` 用于 `agentForConversation`/`agentForProject`/`defaultAgentInfo`（不改显式 forcedAgent）；日志 warn。
- [ ] core：对 supportPromptArg 的 Agent 在 live 未就绪时先等 PTY 输出安静（`agentReadyQuietMs`/`agentReadyTimeoutMs`）再写提示词；其它 Agent 保持原 readyAt 逻辑避免测试卡住。
- [ ] 运行 `node --test "server/test/agent-availability.test.js" "server/test/channels-core.test.js"`。

### Task 4: 前端测试聊天区改造

**Files:**
- Modify: `web/src/channels/useChannels.ts`（ChannelMessageItem 加 simulated；新增 sendMessage API 与类型）
- Modify: `web/src/channels/ChannelsView.vue`（sim 区模板/脚本/样式）
- Modify: `shared/i18n/zh-CN.js`、`shared/i18n/en.js`（channels.sim.* 新增/更新词条，中英对称）

- [ ] 新增大输入框（rows=5，可拉伸，Enter 换行，Ctrl+Enter 发送）。
- [ ] 自动目标群：从非模拟最新消息 → 非模拟会话 → 已配置会话里取最近群；输入区上方展示目标群；无目标时提示；高级选项可覆盖 conversationId 与 userId。
- [ ] 每个 AI 回答气泡下加「发送到钉钉群」按钮与发送状态（发送中/已发送/失败重试）。
- [ ] 新增「回答后自动发送到群」勾选（默认关）；simulate 始终 forward=false，自动发送走 sendMessage。
- [ ] 清空对话重置发送状态与错误。
- [ ] 词条中英同步。
- [ ] 运行 `npm.cmd run typecheck` 与 `npm.cmd run check:i18n`。

### Task 5: 全量验证与本地实测

- [ ] 运行 `npm.cmd run test:server`、`npm.cmd run test:web`、`npm.cmd run typecheck`、`npm.cmd run check:i18n`。
- [ ] dev 后端自动重载后，用本地测试会话验证：发问 → 返回回答 → 调用 `/api/channels/send` 到最近群（真实群发送前先向用户确认）。
