# UI 设计：文件关联设置区移除 .bat 选项

## 1. 范围

仅调整设置面板（`web/src/components/TerminalView.vue`）「文件关联」分区的扩展名复选框列表数据来源，不新增/修改组件布局与样式。

## 2. 布局与组件

- 现有结构保持不变：标题「文件关联」→ 启用复选框（`term.file_assoc_label`）→ 提示（`term.file_assoc_hint`）→ 扩展名复选框组（`div.assoc-exts` 内 `label.assoc-ext` 循环）→ 通用提示（`term.file_assoc_common`）。
- 扩展名列表来自 `GET /api/file-assoc` 的 `extensions`；服务端移除 `.bat` 后，复选框组自动少一项，无需改动模板、样式或 i18n 词条。

## 3. 状态与交互

| 状态 | 表现 |
| --- | --- |
| 首次打开（未保存偏好） | 默认勾选除 `.txt` 之外的 13 项；不显示 `.bat` |
| 旧偏好含 `.bat` | 加载后 `.bat` 不在列表，`assocLoadedSel` 与展示均不含 `.bat`；保存时提交其余勾选 |
| 保存 | 与现有「确定」按钮流程一致：脏值检测后 `POST /api/file-assoc`；失败提示沿用 `term.file_assoc_failed` |
| 不可用（非 win32 / dev） | 与现有一致，整个文件关联区不显示 |

## 4. 响应式与可访问性

- 复选框换行布局（`flex-wrap: wrap`）不变；少一项不影响窄屏换行。
- 原生 `<input type="checkbox">` + `<label>` 的可访问性保持不变；无新增可聚焦/不可访问元素。

## 5. 文案

- 不新增 i18n 词条；既有中英文词条不变（`shared/i18n/zh-CN.js`、`shared/i18n/en.js` 键集合保持对称）。

## 6. 追加：PPT 演示顶部 title 与底部翻页栏自动隐藏

### 6.1 布局与元素

- 顶部 `header.df-ppt-head`：文件名 `df-ppt-file`、当前页标题 `df-ppt-title`、导出按钮、关闭按钮。
- 底部 `footer.df-ppt-foot`：上一页/页码/下一页、隐藏翻页栏按钮。
- 布局与 DOM 不变；仅通过 `is-auto-hidden` 类控制两栏显隐。

### 6.2 显隐行为

| 场景 | 顶部 title 栏 | 底部翻页栏 |
| --- | --- | --- |
| 打开 PPT / 翻页 / refresh | 展示 | 展示 |
| 无操作满 3 秒（未悬停、指针不在顶部/底部区域） | 淡出隐藏（上移 14px、`opacity:0`、`pointer-events:none`） | 淡出隐藏（下移 14px、`opacity:0`、`pointer-events:none`） |
| 指针移入/靠近顶部 title 区域 | 同时展示两栏 | 同时展示两栏 |
| 指针移入/靠近底部翻页区域 | 同时展示两栏 | 同时展示两栏 |
| 指针离开且不悬停 | 重新计时 3 秒后隐藏 | 重新计时 3 秒后隐藏 |
| 点击「隐藏翻页栏」 | 永久隐藏（`is-nav-hidden`） | 永久隐藏（`is-nav-hidden`） |

- 指针靠近判定沿用底部约 110px 阈值，顶部增加约 110px 阈值；同时监听两栏自身 `pointerenter`/`pointerleave` 与 `:hover`，保证停在栏上不会自动隐藏。
- 动画与现有底部栏一致：`0.35s ease` 透明度/位移/可见性过渡。

### 6.3 响应式与可访问性

- 隐藏时 `pointer-events:none` 且 `visibility:hidden`，不会拦截幻灯片点击/翻页；鼠标移回顶部或底部区域即重现。
- 按钮文案、`title`、`aria-pressed` 语义与现有一致；无新增焦点元素。
