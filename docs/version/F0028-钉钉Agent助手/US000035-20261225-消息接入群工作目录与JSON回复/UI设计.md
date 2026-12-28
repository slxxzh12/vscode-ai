# UI设计：消息接入群工作目录与 JSON 回复

> 范围仅「代理 → 消息接入」页（`web/src/channels/ChannelsView.vue`）；复用 Element Plus 组件与既有页面壳子，不新增独立页面。文案全部走 `shared/i18n/zh-CN.js`/`en.js`（`channels.workdir.*`、`channels.default_agent.*`、`channels.conversations.*`）。

## 1. 布局

自上而下：

1. 页头：标题 + 操作按钮（重新加载 / 启动 / 停止 / 保存）。
2. 各通道卡片（既有）：启用开关、配置字段、环境覆盖提示、模拟消息调试（`simulate`）。
   - **默认启动设置**区块（新增，仅 `js` 页签）：位置与其它页签的「群会话设置」区块一致（页面下方、模拟调试区顶部），不放页签上方；标题 + 保存按钮，内含：
     - 默认启动 Agent：`el-select`（clearable，选项来自 `GET /api/agents`，展示 `name`/`id`）。
     - 默认工作目录：`el-select`（可筛选/清空，允许输入本机目录路径，带浏览按钮触发 `pickFolderPath()` 系统目录选择框，复用 `/api/projects/pick`）。
   - 每个通道页签内（配置字段/提示之后、模拟调试之前）新增**群会话工作目录**区块，只展示本通道（`row.channel === ch.id`）的群会话：
     - 标题 + 提示文案（本通道每个群/会话可单独配置工作目录；未配置的群使用默认工作目录）。
     - `el-table`（`size="small"` `border` `max-height="260"`），列：
       - 会话 ID（已观察行禁用不可改）；
       - 工作目录（`el-select` 可输入/清空 + 浏览按钮调用 `pickFolderPath()`）；
       - 操作（删除，`el-button link type="danger"`）。
     - 表格空态显示提示文案；表格下方「新增群目录」`el-button`，追加一行可编辑（通道固定为当前页签 + 空会话 ID/工作目录）。
   - 历史 `conversations` 中通道不在当前通道列表的行不展示，但保存时原样保留提交，不丢数据。
5. 日志卡片（既有）。

## 2. 数据与状态

- 读取：`GET /api/channels/config` → `form = { workDir, defaultAgent, conversations, channels }`。
- 表格数据合并（按通道页签过滤）：
  - 已配置项：`config.conversations`（`observed: false`，通道由所在页签固定）；
  - 已观察群会话：`config.conversationSessions` 中未出现在已配置项的（`observed: true`，会话 ID 禁用，`workDir` 初始为空）。
  - 去重键：`channel:conversationId`。
- 模拟调试默认会话 ID 优先回填已观察到的该通道 `conversationId`。
- 保存：表中只提交 `channel && conversationId && workDir` 都非空的行（空行被过滤）；连同 `workDir`、`defaultAgent`、其余既有配置一起 `POST /api/channels/config`。
- 加载中/操作中：按钮 `loading` 防重复提交；错误用 `ElMessage` 提示（既有 `doAction`/`saveAll` 机制）。

## 3. 交互

- 目录选择：点击「浏览」→ `pickFolderPath()` → 返回路径写入当前行或全局 `workDir`；取消不变；失败提示本地化错误。
- 新增行：点击「新增群目录」在表格末尾追加一行，通道固定为当前页签，可编辑会话 ID、工作目录；未填完保存时自动忽略。
- 删除行：点击「删除」从表单移除；保存后生效。
- 已观察行：通道禁用，避免与已观察 `conversationId` 的通道归属不一致；用户可填工作目录使其变为有效配置。
- Agent 下拉：从 `/api/agents` 加载；为空时只显示占位，保存空值表示不指定默认 Agent（回退系统默认/记录 Agent）。

## 4. 状态与边界

- 无已配置/已观察群会话：表格显示空态文案，仍可手动新增。
- 群会话 `workDir` 与默认 `workDir` 都为空：保存合法，运行时回退用户绑定项目/默认项目。
- 端口切换/刷新：配置来自当前端口 `channels/config.json`，刷新后保持。
- 配置路径不存在：保存不做阻塞校验；运行时回复「工作目录不存在」并记录日志（见 `安全设计.md`）。

## 5. 响应式与可访问性

- 卡片纵向流式布局，表格 `max-height` 内滚动，窄屏横向滚动由 `el-table` 承接；目录/Agent 下拉与浏览按钮同一行使用 flex（`min-width:0` 防溢出）。
- 所有控件使用 Element Plus 原生可访问性（label、focus、键盘操作）；目录选择按钮有明确文案；删除按钮使用危险色 + 文本「删除」，不只靠颜色表达。
- 新增/删除/保存不依赖拖拽；不引入自定义原生表格/弹窗/下拉。

## 6. 与方案/验收的对应

- 默认工作目录/默认 Agent 与群会话表格 → `方案设计.md` 第 3、5 节，`验收清单.md` A1/A2/A4。
- 配置读写字段 → `api.yaml`。
- 目录不存在校验/权限与日志 → `安全设计.md`、`验收清单.md` A1/A3/A5。
