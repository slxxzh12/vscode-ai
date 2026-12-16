# UI设计：PPT 红色科幻封面与文件名样式

> 范围：PPT 封面页（`kind='cover'`）的红色科幻预设与样式来源；封面布局/字号/动画/导出规则沿用 US000027，不改变正文页。样式实现同步落在 `shared/markdown-ppt.css` 与 `markdown-viewer/src/vue/styles/ppt.css`。

## 1. 布局与结构

- 封面 DOM 结构不变：`.df-ppt-cover[data-bg][data-title-size]` > `.df-ppt-cover-geo > svg[data-scene]` + `.df-ppt-cover-inner` + `.df-ppt-cover-extra`。
- 布局仍为左对齐主视觉、右侧场景留白；安全区、遮罩、logo 位置、额外键值右下玻璃面板均沿用 US000027 UI 设计。
- 首章节解析出的字段映射到既有节点：`汇报人` → 元信息作者、`汇报时间` → 日期、`部门` → 公司；其它键值 → `.df-ppt-cover-extra` 列表；标题 → `.df-ppt-cover-title`。

## 2. 6 套预设视觉规范

统一：深空/深红暗底 + 高光强调色 + Aurora 光晕 + 右侧内联 SVG 场景；标题区保持干净、高对比白色文字。

| 预设 | 主色板 | 场景元素（`data-scene`） |
| --- | --- | --- |
| `sci-fi-hud`（蓝色默认） | 底 `#02060f → #06152b`；强调 `#5cc8ff`；次强调 `#7c9cff` | HUD 引擎网格/面板/刻度/数据柱/角标（`hud`） |
| `sci-fi-orbit` | 底 `#030512 → #0a1230`；强调 `#7aa7ff`；次强调 `#a78bfa` | 行星弧线/轨道环/星图刻度（`orbit`） |
| `sci-fi-circuit` | 底 `#020a0e → #051a1f`；强调 `#4fe3d0`；次强调 `#5cc8ff` | 电路走线/节点/面板细线（`circuit`） |
| `sci-fi-red-hud`（新增） | 底 `#140306 → #2a090c`；强调 `#ff4d4d`；次强调 `#ff6a3d` | 沿用 HUD 场景结构，红色配色（`hud`） |
| `sci-fi-red-orbit`（新增） | 底 `#120206 → #280a12`；强调 `#ff4f5e`；次强调 `#ff8a5c` | 沿用轨道/行星场景结构，红色配色（`orbit`） |
| `sci-fi-red-circuit`（新增） | 底 `#120404 → #260a06`；强调 `#ff3b30`；次强调 `#ff7a45` | 沿用电路场景结构，红色配色（`circuit`） |

- 红色预设在两份 CSS 中挂同一组变量：`--df-cover-bg-a/b`、`--df-cover-accent`、`--df-cover-accent-2`、`--df-cover-glow-a/b`；并补 `oklch()` 覆盖（色相落在红/橙红区间），hex/rgba 为兜底。
- `.df-ppt-cover-geo::before` 的斜线/网格与扫描带原硬编码蓝色 rgba 改为跟随 `--df-cover-accent`（必要时用 `color-mix`，保留兜底），确保红色预设下公共装饰层不带蓝色。
- 场景 SVG 中固定深色（orbit 行星渐变外圈等）由 palette 参数化，不残留蓝色系深色。
- 标题/副标题/元信息/额外键值字号、分档（`data-title-size`）、颜色对比目标、`text-wrap: balance` 与 `overflow-wrap: anywhere` 全部沿用 US000027。

## 3. 样式来源与状态

- 文件名关键词与 `background` 优先级（详见 `方案设计.md` 4.2）：显式 `background` > 文件名关键词 > 默认 `sci-fi-hud`；旧 `tech-*` 仍映射到 `sci-fi-hud`；图片背景仍为 `data-bg="image"`。
- 文件名不改变封面 DOM 结构，只决定 `data-bg` 与对应场景 SVG。
- 首章节模板（示例标准）：

```markdown
# 报告标题
汇报人：张三
汇报时间：2026-12-16
部门：平台研发部
版本：v1.0
```

  封面渲染标题 + 元信息（张三 · 2026-12-16 · 平台研发部）+ 右下额外键值（版本 v1.0）。
- 缺字段不渲染空占位；额外键过多时沿用右下玻璃面板滚动（`max-height:30vh; overflow:auto`）；长标题换行不裁切。

## 4. 交互、动效与导出

- 指针微交互 `attachCoverFx`、Aurora/漂移/扫描/星点动画、`prefers-reduced-motion` 关闭动画、导出时 `.is-exporting` 暂停动画：全部沿用，不为红色预设新增动画。
- 无障碍：装饰层 `aria-hidden="true"`、文字为真实 DOM；红色文字对比目标与蓝色一致（标题白字、副标题/元信息高亮红系仍满足可读性）；不靠颜色单独传达信息。
- 导出一致性：红色场景与光晕均为内联 SVG/CSS，可被 `html-to-image` 截图；不新增外部字体/图片/重滤镜。

## 5. 响应式

- 沿用 `@media (max-width: 720px)` 规则（缩小边距/logo/额外键值面板，标题保持下限）；红色预设不新增特殊断点。

## 6. 与方案/验收的对应

- 6 套预设置换与红色色板 → `方案设计.md` 3.2、`验收清单.md` A1/A2/A3。
- 文件名样式与优先级 → `方案设计.md` 3.1/4.2、`验收清单.md` B1/B2/B3。
- 首章节标准模板与封面字段映射 → `方案设计.md` 3.3/3.4、`验收清单.md` C1/C2/C3。
- 导出/无障碍/响应式回归 → `方案设计.md` 4.3、`验收清单.md` D3。
