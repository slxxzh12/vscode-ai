# UI设计 — US000036-20261226-AI识别文档目录代码仓与分支并克隆

## 1. 入口与布局

- 位置：`web/src/components/CodeStats.vue` → 「代码生成流水线」页签 → 文档配置区。
- 「套用默认目录」按钮所在 `.docdefaults` 行新增按钮 **「AI 识别目录」**（与现有按钮同一视觉层级，`.pick` 样式）。
- 禁用条件：`docState.base.path` 为空、detect/apply 作业运行中、`docInitRunning` 为 true。
- 页面右侧 `AutoCommitTasks`、现有表单与分组保持不变；不新增独立页签或弹窗入口。

## 2. 识别进度与任务跳转

- 点击后按钮进入 loading 文本（「识别中…」），下方出现识别进度区（复用/仿 `initprogress` 样式）：
  - 当前状态：排队中 / 运行中 / 完成 / 失败；
  - 标题行提供「查看任务 →」按钮，调用 `requestSchedulerOpen({ taskId, jobId })` 跳到「定时任务 → 任务队列」定位该 `docscan` 作业；
  - 失败时显示可读错误（如 `no-workflow`、`agent-failed`、`timeout`、`bad-json` 的 i18n 文案）。
- 任务队列/作业列表中 `docscan` 类型有中文/英文标签与图标（如「文档目录识别」/「代码仓获取」），可点击按 `agentSessionId/agentId` 打开对应 agent 会话。

## 3. 确认弹窗（el-dialog）

- detect 成功且 `result.ok` 时自动打开；`append-to-body`、可关闭（右上角 × 等价取消）；宽度自适应（`width: min(920px, 92vw)`）。
- 标题：「AI 识别结果确认」。
- **区域 A：文档目录槽位（7 行）**
  - 每行：`el-checkbox`（默认全选）+ 槽位名称（中英 i18n：知识库/方案仓/工作流/经验库/代码仓/skills/rules）+ 路径文本（只读展示，长路径省略并 title 悬浮完整路径）+ 来源标签 `el-tag`（AI 识别 / 默认回退）。
  - 表头/说明：只覆盖勾选的槽位；缺失回退项显示「默认」标签。
- **区域 B：代码仓列表（表格）**
  - 使用 `el-table`：列 `勾选`（`el-checkbox`，默认勾选识别到的仓库）、`地址`（URL，只读展示）、`分支`（`el-input` 可改，placeholder=默认分支，空=默认分支）、`当前所在位置`（本地路径，可空，只读/可改文本）、`目标目录`（`el-input` 可改，默认 `<base>/code/<仓库名>`，提示必须位于 `<base>/code` 内）。
  - 无识别到仓库时显示空状态说明（可稍后手动初始化）。
  - 每行可勾选启用；分支/目录修改即时保留在弹窗本地草稿，取消不改任何配置。
- **弹窗底部按钮**：
  - 「取消」（次按钮，关闭弹窗，不改 `docState`、不发起 apply）；
  - 「确认」（`el-button type="primary"`）：先只写勾选槽位 → 再发起 apply。confirm 期间按钮 loading 防重复提交。

## 4. 确认后的路径展示与 apply 结果

- 确认后关闭弹窗，文档配置区：
  - 表单输入框同步显示已写入的槽位路径并勾选，`base` 保持当前值；
  - 新增「已应用路径」摘要块（`.doc-applied`，`role="status"`）：列出 7 槽位名称 + 路径（只读文本），以及代码仓目录 `code/<仓库名>` 与分支；
  - 随后显示 apply 进度/结果表：每仓一行 `动作`（`el-tag`：cloned/pulled/exists/skipped/failed）+ `分支` + `路径` + `原因/错误`；失败/告警使用错误色，可读文本（i18n）。
  - 提供「查看任务 →」跳转对应 apply 作业。
- apply 完成后自动开启方案监控：
  - 调用 `POST /api/pipeline/watch {enabled:true}`，成功后 `watchOn=true`、常规提示「已开始监控方案变化」与最近扫描时间/待处理数由现有 `loadWatch` 轮询更新；
  - 开启失败在 docError 区展示可读错误，不回滚已应用路径/代码/AGENTS.md。

## 5. 状态与交互细节

| 状态 | 表现 |
| --- | --- |
| base 为空 | 「AI 识别目录」禁用，title/tooltip 提示先选文档仓根目录 |
| detect 排队/运行中 | 按钮 loading+禁用；进度区显示运行中；同一 base 再次点击不发重复请求（前端保护 + 服务端去重） |
| detect 失败 | 进度区显示失败原因；不弹窗；按钮恢复可点 |
| detect 成功 | 自动弹确认弹窗；默认全选槽位与仓库 |
| 弹窗取消 | 关闭弹窗，配置不变，按钮恢复可点 |
| 确认后写入 | 表单与摘要同步更新；发起 apply 并轮询 |
| apply 运行中 | 结果表显示进行中/逐仓结果；按钮禁用 |
| apply 完成 | 展示逐仓结果；自动开启 watch；显示监控运行状态 |
| 页面刷新 | 仅当 detect 作业进行中有 `jobId` 时可恢复轮询；不自动重复发起 apply；已结束作业通过「查看任务」或 `?base=` 最近作业展示结果 |

## 6. 响应式与可访问性

- 弹窗内槽位列表与代码仓表格在窄屏（< 720px）纵向滚动；表格列可横向滚动；不遮挡底部按钮。
- 所有按钮/复选框有可读文本标签；弹窗标题与内容有语义标题层级；状态区使用 `role="status"` / `aria-live="polite"`。
- 键盘：Tab 可聚焦按钮/复选框/输入框；Esc 关闭弹窗（等价取消）；确认按钮默认焦点。
- 错误文案与状态色不单靠颜色区分（同时有文本标签）。

## 7. i18n 词条（中英同步）

新增 `codestat.docs.*` 词条（`shared/i18n/zh-CN.js` 与 `en.js` 键集合对称）：`ai_analyze`、`ai_analyzing`、`ai_analyze_title`、`ai_analyze_slots`、`ai_analyze_slots_hint`、`ai_analyze_source_ai`、`ai_analyze_source_default`、`ai_analyze_repos`、`ai_analyze_repos_empty`、`ai_analyze_col_url`、`ai_analyze_col_branch`、`ai_analyze_col_local`、`ai_analyze_col_target`、`ai_analyze_branch_ph`、`ai_analyze_confirm`、`ai_analyze_applied`、`ai_analyze_apply_running`、`ai_analyze_apply_done`、`ai_analyze_apply_failed`、`ai_analyze_action_cloned|pulled|exists|skipped|failed`、`ai_analyze_err_no_workflow|agent_failed|timeout|bad_json`、`ai_analyze_watch_started|watch_failed`；作业类型标签 `jobs.type.docscan` / `sched.type.docscan` 等中英词条。
