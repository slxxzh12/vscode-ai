# UI 设计：静态网站 Markdown 页与编辑器预览统一外观

## 1. 设计目标

静态网站 `.md` 页面在浏览器端由共享 `MarkdownViewer` 渲染后，应与应用内 DocViewer 预览呈现同一套视觉语言：

- 内容排版、字体、间距、列表、引用、代码块/高亮、表格（Element Plus）、Mermaid/ECharts/X6、PPT 封面与样式块均复用 `@devflow/markdown-viewer` 的唯一内容样式。
- 保留静态网站已有的页面外壳：920px 版心、左侧文件树、访问日志/主题等行为；内容样式只作用于 `.md-body` 内，不污染树面板与页面壳。

## 2. 布局

### 2.1 静态网站 Markdown 页

```text
┌────────────────────┬──────────────────────────────────────────┐
│ 左侧文件树 #df-tree │  .md-page (max-width: 920px, 居中)        │
│ 260px 固定          │  ┌────────────────────────────────────┐  │
│ 目录展开/文件链接    │  │ .mdv > .md-body（共享内容样式）      │  │
│                    │  │ 标题 / 段落 / 表格 / 图表 / PPT入口   │  │
│                    │  └────────────────────────────────────┘  │
└────────────────────┴──────────────────────────────────────────┘
```

- 页面背景、文字色、边框、强调色使用同一套主题变量（`--bg*`/`--tx*`/`--bd`/`--ac*`/`--hl*`），Web 端由 `web/src/styles.css` 提供，静态页由页面壳 + `.mdv` 变量提供，值保持一致。
- 页面壳保留 `padding: 28px 24px 64px; max-width: 920px; margin: 0 auto;`；树面板宽度/媒体查询沿用现有实现（≤700px 时 200px，正文 `body{margin-left:200px}`）。
- 移动端/窄屏：内容区自适应宽度，表格维持横向滚动（Element Plus 表格外层可横向滚动，不撑破版心）。

### 2.2 内容区域

- 直接复用 `.md-body` 全部样式：标题层级（h1/h2 下边框）、段落、无序列表圆点/有序列表编号卡片、嵌套列表边框、引用、hr、代码块、行内代码高亮、`md-raw-table`、`.md-el-table`、Mermaid 行/图、ECharts、X6 流程图、PPT 样式。
- 静态站不显示编辑类 UI：无源码定位高亮（`data-src-from`）、无行内编辑虚线框、无分栏/源码切换、无图表编辑按钮。DocViewer 保留这些交互（样式只保留在 Web 端 scoped 规则中）。
- PPT 文档：保留现有 `打开 PPT` 等入口与翻页/导出交互（由共享 `createPptController` 提供），与 DocViewer 中的 PPT 外观一致。

## 3. 组件

| 组件/区域 | 职责 | 复用关系 |
| --- | --- | --- |
| `.mdv` 容器 + `.mdv-body.md-body` | 承载共享内容样式、主题属性 `data-mdv-theme` | `MarkdownViewer.vue`（`markdown-viewer/src/vue/MarkdownViewer.vue`） |
| `.md-page` 页面壳 | 版心与留白、挂载前占位、`<noscript>` | `server/markdown-page.js` |
| `#df-tree` 树面板 | 静态网站目录树（现有） | `server/proxy-static.js` 注入，不变 |
| Element Plus 表格 | 排序/筛选/滚动，与 DocViewer 一致 | `table-renderer.ts` + 引入 Element Plus CSS |
| Mermaid/ECharts/X6 | 图表渲染/错误提示 | `core/markdown-client.js` / `markdown-charts.js` + `useMarkdownViewer` |
| PPT 控制器 | 封面/翻页/导出入口 | `vue/ppt.ts` + `core/markdown-ppt.js` |

## 4. 状态

- **加载中（客户端渲染前）**：页面壳中的占位容器保留版心底色与最小高度，不显示未渲染的原始 Markdown 文本（原文仅存在于 `application/json` 配置脚本中）；内容出现前不产生大幅布局跳动。
- **渲染完成**：共享管线注入正文与增强 DOM；Mermaid 等异步增强期间可沿用现有 `data-df-pending`/`data-processed="false"` 隐藏策略避免闪动（与 DocViewer 一致）。
- **渲染失败/单图错误**：Mermaid/ECharts 失败显示共享错误文案（按 `locale`）；`mermaid-data` 读取失败显示错误块；整页不白屏。
- **无 JS**：`<noscript>` 在 `.md-page` 区域显示清晰的本地化提示（如"需要启用 JavaScript 查看此 Markdown 文档"），保留页面背景/文字可读配色。
- **主题状态**：
  - 显式 `light`/`dark`：使用 `.mdv[data-mdv-theme]` 与页面壳对应变量。
  - `auto`：从 `documentElement.dataset.theme` 读取（Web 端 `theme.ts` 写入、静态页 `THEME_INIT_SCRIPT` 从 `localStorage.devflow-theme` 读取）；未设置时按 `prefers-color-scheme`。
  - 运行时主题变化（同源页面 `storage`/`data-theme` 变化或系统偏好变化）触发内容重新增强/主题属性更新；不得出现页面壳浅色而内容仍深色的错位。
- **空文档/仅 frontmatter**：渲染为空内容区，不报错。

## 5. 交互

- 链接：Markdown 内的相对链接、外链、锚点可点击；静态站相对 `.md` 链接跳转到对应渲染页（保持浏览器默认导航，不拦截）；外链按现有 `target="_blank" rel="noopener"` 行为。
- 表格：Element Plus 表格的排序/筛选/横向滚动可用；长表格不破坏页面壳布局。
- 代码块：保持横向滚动，不强制换行（与编辑器预览一致）。
- 图表：Mermaid/ECharts/X6 按现有交互；静态站不提供流程图编辑/源码定位。
- 树面板：目录 `details` 展开/收起与文件跳转保持现有行为；树面板与正文互不遮挡。
- 主题切换：同源场景下 Web 端切换主题后刷新/重开静态页立即生效；错误/失败提示跟随语言与主题配色。

## 6. 响应式

- `≤700px`：树面板缩为 200px、正文 `margin-left` 随之调整（沿用现状）；内容区宽度自适应，表格/图片不溢出页面。
- `≤640px`：Mermaid `row` 图表组改为纵向排列（共享样式现有媒体查询）。
- 静态站页面允许缩放；字体大小与行高沿用共享 `.md-body`（14px/1.7）。

## 7. 可访问性

- 语义结构保持 `title`、`<article>`/`.md-body`、标题层级、列表、表格（Element Plus 自带语义）、链接文本。
- `<noscript>` 提示为可读文本，对比度满足当前主题（浅色/深色均使用 `--tx` 与 `--bg`）。
- 表格表头/按钮具备可聚焦与键盘操作（Element Plus 既有行为）；静态站不加入纯鼠标专属交互。
- 主题切换不依赖颜色作为唯一状态提示；图表错误文案同时包含文本信息。
- 语言：`mdv-config.locale` 由服务端 `getLocale()` 注入，共享 i18n 文案（Mermaid 错误、表格筛选确认、PPT 文案、noscript 提示）中英均补齐。

## 8. 验收关联

- 布局/版心/树面板 → 验收 C4、A5
- 组件与样式统一 → 验收 B1-B5、C1-C3
- 状态/交互/响应式 → 验收 B2-B5、C3、E3
- 可访问性与语言 → 验收 A5、C3、F2
