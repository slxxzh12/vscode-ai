# UI 设计：工作流完成标记识别健壮化（含手动推进箭头）

## 1. 涉及界面

- 终端输入区上方「扁平流水线」：`web/src/components/TerminalView.vue` 的 `.pipeline`（`:2052`）内的节点 `.pipenode`/`.pchip` 与节点间箭头 `.pipearrow`（`:2075`）。
- 右侧 ⚡Workflows 面板：`web/src/components/WorkflowPanel.vue`（既有「下一步」按钮，`:48`）。
- 相关服务端：`server/ws-gateway.js:157-162`（`WF_NEXT`）、`server/workflow-group-run.js:105-110`（`advance`）。

## 2. 箭头可点击推进（R6）

- **哪个箭头可点**：只让「当前运行步骤右侧、下一步尚未打勾」的那个 `→` 可点击——即 `wfRun.status ∈ {running, paused}` 且箭头恰在 `currentIndex` 与 `currentIndex+1` 之间。
- **外观**：
  - 可点：正常颜色（hover 提亮、`cursor:pointer`、`title` 提示「推进到下一步」）。
  - 不可点：半透明/`cursor:default`（其余箭头、无运行时）。
  - 已完成（lit）箭头保持绿色，不可点。
- **点击行为**：发 `C2S.WF_NEXT { runId }` → 服务端 `run.advance()`：当前步 `done`、`currentIndex+1`、**立即开始下一步并写入其提示词**；UI 收到 `WF_STATUS` 后高亮顺移到下一步。
- **一次点击到位**：即使下一步是 `manual`，也应在同一次点击里完成当前步并**发出下一步提示词**（消除“点一次只打勾不发提示词”）。

## 3. 组件/样式要点

- `.pipearrow` 从 `<span>` 改为可点元素（加 `@click` + `role="button"` + `:class` 控可点态），不新增自造控件；仅一个 `<span>`/`<button>`，符合“确无 Element Plus 对应控件时的轻量原生控件”。
- 可点判定抽纯函数 `isAdvanceArrowClickable(run, arrowIndex)`（`currentIndex`/`status`/下一步 `status`），便于单测。
- 点击处理 `advanceStep()`：`props.center`/`terminal.send(C2S.WF_NEXT, { runId: wfRun.runId })`；无 run 时 no-op。

## 4. 交互状态

| 运行状态 | 箭头 | 点击 |
| --- | --- | --- |
| 无运行 | 全部不可点 | 无响应 |
| running/paused，箭头=currentIndex+1 且下一步未 done | 可点（高亮 hover） | 推进到下一步并发提示词 |
| running/paused，其它箭头 | 不可点/半透明 | 无响应 |
| 前进方向已完成（lit） | 绿色、不可点 | 无响应 |

## 5. 无障碍 / 细节

- 可点箭头有 `title` 文案（i18n 中英：「推进到下一步」/「Advance to next step」）。
- 键盘可用（可点元素可聚焦，`Enter`/`Space` 触发）。
- 不改变既有点击 chip 填充提示词的行为（`.pchip` 的 `@click` 不动）。

## 6. 与设计对应

| UI 点 | 对应设计 |
| --- | --- |
| 「下一步未打勾」箭头可点→推进 | 方案 1.3 R6、3.1、5.3、T7、验收 D1 |
| 一次点击发出下一步提示词 | 方案 3.1、T8、验收 D2 |
| 其余箭头不可点 / 无运行不响应 | 方案 3.1、T7、T9、验收 D3 |
| 可点判定纯函数 | 方案 T9 |
