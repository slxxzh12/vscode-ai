# UI 设计：系统清理扫描动态展示与卡住识别

## 1. 涉及界面

- 「系统清理」工具主界面 `web/src/tools/disk-clean/DiskCleanTool.vue`：
  - 顶部操作条 `.bar`（`:116-124`）：分析/清理/设置按钮 + 进度文字。
  - 分类列表 `.groups`（`:128-142`）：每分类状态/大小/文件数。
- 扫描态动效复用 `web/src/components/RunningSpinner.vue`。
- 进度条用 Element Plus `el-progress`（`web/src/main.ts` 已全局注册）。
- 相关数据来源 `web/src/tools/disk-clean/useDiskClean.ts`。

## 2. 扫描态布局与信息层级

扫描中（`phase==='scanning'`）操作条区域自上而下：

1. **动效 + 状态**：`RunningSpinner` + 「正在分析」。
2. **进度条**：Element Plus `el-progress`，显示分类完成度百分比；扫描中 `striped striped-flow` 持续流动，完成态 `success`。
3. **当前路径**（信息主角，优先展示）：单行 `text-overflow: ellipsis`，`title` 为完整路径，等宽字体。
4. **计数**：「已发现 N 文件 / M 字节」（随进度增长）。
5. **已用时**：「已用 Xs」（每秒更新）。
6. **卡住提示（条件出现）**：`now - lastProgressAt >= 11s` 时显示一行警示「已 Xs 无新进度，可能较慢或疑似卡住…」+「取消分析」按钮。

非扫描态：不显示上述区块，操作条恢复为「分析/重新分析」。

信息层级原则：进度条给出「有在推进」的整体感，路径是「具体在跑什么」的强信号，故进度条在前、路径次之；卡住提示仅在异常空闲时插入，不打扰正常进度。

## 3. 组件与样式要点

- 路径用现有 `.path` 类（已存在，等宽字体 + `word-break`）；扫描条内另加单行省略容器，避免长路径撑破布局。
- 计数/计时沿用 `.progress` 文字样式（`12px`，`--tx3`）。
- 进度条用 `<el-progress :percentage="pct" :striped="scanning" :striped-flow="scanning" :stroke-width="8" />`；`pct = Math.floor(doneCats/totalCats*100)`（总量为 0 时按 100）；扫描中 `striped + striped-flow` 使条持续流动；不另造进度条。
- 卡住提示使用 `.warnbox` 风格（`--warn2` 边框/文字），与结果弹窗警示一致。
- 「取消分析」为次级按钮（`.btn`，非 primary），避免误触主操作。
- 所有新增文案走 i18n（中英），禁止硬编码中文；键示例见方案 §6 T8。

## 4. 交互状态

| 状态 | 展示 | 操作 |
| --- | --- | --- |
| 扫描中·正常 | 流动进度条 + 路径 + 计数 + 已用时 | 可「取消分析」 |
| 扫描中·疑似卡住 | 上述 + 警示行 | 可「取消分析」 |
| 取消后 | 复位为非扫描态；如无结果则提示可重新分析 | 可「分析」 |
| 完成 | 进度条 100% / success，进入 ready（沿用现有） | 可勾选清理 |

## 5. 响应式 / 无障碍

- 路径单行省略 + `title` 全文，窄屏不换行挤压布局。
- 每秒计时更新仅扫描态启用，避免无谓重渲染。
- 进度条 `striped-flow` 与 `RunningSpinner` 提供动效；按需 respect `prefers-reduced-motion`（该偏好下关闭 `striped-flow`，仅保留百分比）。
- 取消按钮可键盘聚焦点击；文案含明确动词「取消分析」。

## 6. 与设计对应

| UI 点 | 对应设计 |
| --- | --- |
| 进度条（分类完成度 + 流动） | 方案 3.2、T6、T7、验收 A5 |
| 路径/计数/计时展示 | 方案 3.2、T6、T7、验收 A1-A3 |
| 卡住警示行 | 方案 3.2、5.2、T6、验收 B1/B2 |
| 取消分析按钮 | 方案 3.1 stop、3.2、T3/T4/T6/T7、验收 C1-C3 |
| i18n 文案 | 方案 T8、验收 E2 |
