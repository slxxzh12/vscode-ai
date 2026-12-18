# UI设计 — US000032-20261217-Agent驱动代码仓初始化与知识库补全

## 1. 范围与入口

- 位置：代码统计页签 → 「代码生成流水线」页（`web/src/components/CodeStats.vue` 左侧配置区，文档仓/代码仓分组）。
- 入口：
  1. 修改/选择「文档仓根目录（base）」后仅回填并保存目录，不自动触发初始化；
  2. 代码仓行「从 README 获取」按钮（`CodeStats.vue:729`）；
  3. 底部「初始化」大按钮（`CodeStats.vue:752`）。
  4. 初始化扫描必须由用户人工点击上述按钮触发。
- 三个入口统一调用同一后端 `POST /api/pipeline/init`，共用同一运行态与进度展示。

## 2. 布局与组件

在现有代码仓分组下方、底部大按钮上方新增「初始化进度」区域（不改变既有三组目录布局）：

```
初始化进度                                 查看任务 →
  ● 读取 README 及仓库地址      完成（来源：agent，共 3 个仓库） / 已回退正则 / 跳过：无 README
  ● 克隆/更新代码仓            完成（新增 2，更新 1，跳过 0，失败 0）
  ● 初始化文档目录与规范        完成（新建目录 7，规则同步 2）
  ● 生成知识库、agents 与配置   进行中…
```

- 阶段行：状态图标/色点 + 阶段名 + 结果摘要（文本）。
- 标题行右侧「查看任务 →」按钮：有初始化 jobId/taskId 时显示，点击调用 `requestSchedulerOpen` 跳到「定时任务 → 任务队列」并定位该作业。
- 状态集合：`pending`（未开始/等待）、`running`（进行中）、`done`（完成）、`fallback`（回退正则）、`skipped`（跳过，含原因）、`failed`（失败）。
- 仓库结果明细：clone 阶段展示每仓 `仓库名 · 动作（cloned/pulled/exists/skipped/failed）`，失败/跳过显示脱敏原因；条数较多时限制高度滚动。
- 告警/错误区：`warnings` 与 `errors` 以行文本展示（现有 `.docerr` / `.docdone` 样式），`errors` 非空时高亮错误色。
- 运行态：底部两个大按钮/获取按钮禁用；文案分别切换为运行态（复用现有 `codeFetching` / `docInitRunning` 状态，运行中显示「初始化进行中…」）。

## 3. 状态与交互

| 事件 | 交互 |
| --- | --- |
| 选择/修改 base（`onBaseChange`） | 规范化 base → `autoFillFromBase` → `persistDocState`；不自动提交初始化作业，等待人工点击「初始化」/「从 README 获取」 |
| 点击「从 README 获取」/「初始化」 | 提交初始化作业（同 base 活跃作业由后端去重并返回同一 jobId，不重复排队）；同 base 轮询中复用当前轮询，不并发发起 |
| 轮询状态（约 1.5s） | 作业未结束（排队/运行）时持续拉取 `GET /api/pipeline/init/status?jobId=...`；结束后停止，先将 `docState.code.path` 设为结果 `clone.codeDir`（`<base>/code`）并勾选、`persistDocState()` 写回服务端，再刷新 `/api/doc-update` 回填其它目录 |
| 阶段结果到达 | 实时更新阶段行；完成后汇总提示成功/告警/错误 |
| 点击「查看任务 →」 | 切到「定时任务 → 任务队列」并定位该初始化作业；任务队列里 `type=init` 作业标题可点击，按 `agentId + agentSessionId` 打开对应 agent 会话 |
| 页面刷新/重新进入 | 加载完 docState 后若当前 base 非空，调 `GET /api/pipeline/init/status?base=` 恢复阶段进度/告警/错误与查看任务入口；作业仍在排队/运行/待审则继续轮询；已结束只展示结果，不重复提交初始化 |
| 组件卸载/切走 | 清理定时器，避免泄漏；重新进入页面不自动重跑已完成的初始化（仅在 base 变更或手动按钮触发；运行中的作业按上一条恢复轮询） |
| 请求失败/网络错误 | 停止轮询、显示错误信息（现有错误样式），按钮恢复可用 |
| 同 base 重复点击 | 后端去重返回既有 jobId，前端继续轮询该作业，不并发轮询多个 |

## 4. 文案与国际化

- 所有用户可见文案通过 `t()`/`$t()`，`shared/i18n/zh-CN.js` 与 `shared/i18n/en.js` 同时新增对称词条，不在组件中写死中文。
- 新增词条建议：
  - `codestat.docs.init_progress`（初始化进度 / Initialization progress）
  - `codestat.docs.init_phase_readme`（读取 README 及仓库地址 / Read README and repo URLs）
  - `codestat.docs.init_phase_clone`（克隆/更新代码仓 / Clone or update repos）
  - `codestat.docs.init_phase_init`（初始化文档目录与规范 / Initialize docs directories and rules）
  - `codestat.docs.init_phase_generate`（生成知识库、agents 与配置 / Generate knowledge base, agents and config）
  - `codestat.docs.init_stage_pending/running/done/fallback/skipped/failed`
  - `codestat.docs.init_repos_summary`、`codestat.docs.init_repo_*`（动作文案）、`codestat.docs.init_skipped_reason_*`
  - `codestat.docs.init_phase_error`、`codestat.docs.init_running`
  - `codestat.docs.view_task`（查看任务 / View task，复用于初始化进度跳转）
  - `sched.type.init`（文档仓初始化 / Docs init）
- 错误码沿用并新增 `codestat.docs.code_err.*` 的 `no-readme`/`no-url`/`bad-url`/`no-code` 等可读映射。

## 5. 响应式与可访问性

- 窄屏（现有 1180px 断点以下单列布局）进度区域随配置区纵向排列，不横向溢出。
- 阶段状态不仅依赖颜色：每行包含文本状态（完成/进行中/失败等），供色觉障碍用户识别。
- 进度区域使用语义化结构（列表/状态文本可被读屏读取）；运行中按钮 `disabled` 属性保持可访问性状态；不自动抢占焦点。
- 滚动明细区域保留键盘可达的滚动容器（`tabindex="0"` 可选，确保可滚动）。

## 6. 不做

- 不新增弹窗/抽屉；不修改现有目录选择器、分组布局与自动提交任务右侧列表；不改动其它页签 UI。
