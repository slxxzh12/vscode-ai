# UI设计：PPT 科幻封面重设计

> 范围仅 PPT 封面页（`kind='cover'`）；正文页样式不变（后续另立方案）。实际样式实现落在 `shared/markdown-ppt.css` 与 `markdown-viewer/src/vue/styles/ppt.css`（两份同步）。

## 1. 布局

- 封面铺满 `.df-ppt-main`（`.df-ppt-body--cover` 保持 `padding:0; height:100%`）。
- **左对齐主视觉**，垂直居中；内容区安全边距：`padding-inline: clamp(24px, 6vw, 112px)`、`padding-block: clamp(24px, 6vh, 80px)`；标题区最大宽度约 `72%`（`min(72%, 1120px)`），右侧留给场景装饰。
- 层级（自底向上）：
  1. 底色（CSS 径向/线性渐变）；
  2. 图片背景（仅 `data-bg="image"`，`.df-ppt-cover-bg`）；
  3. `::before` 氛围层：Aurora 光晕 + 聚光（跟随 `--df-cover-mx/--df-cover-my`）+ 细网格/扫描线（`mask-image` 渐隐）+ 缓慢旋转的 HUD 环（`@property`）；
  4. `.df-ppt-cover-geo` 内联 SVG 场景（星点/HUD/轨道/电路，JS 确定性生成）；
  5. `::after` 文字区遮罩：左侧深色线性渐变到右侧透明，保证文字对比；
  6. 内容：`.df-ppt-cover-logo`（左上）、`.df-ppt-cover-inner`（标题/副标题/元信息）、`.df-ppt-cover-extra`（右下玻璃面板）。
- 所有装饰层 `pointer-events:none; aria-hidden="true"`；文字始终是真实 DOM 文本（可选中、可被导出截图）。

## 2. 字体与字号（「非常大、非常清楚」）

- 字体栈：`ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`（不加载外部字体，保证导出/离线一致）。
- 标题：字重 800，行高 `1.06`，字距 `0.01em`，颜色 `#f7fbff`；**不使用发光 `text-shadow`**（最多保留极轻的纯黑投影 `0 2px 18px rgba(0,0,0,.45)` 用于层次，不影响边缘清晰度）。`text-wrap: balance`；`overflow-wrap: anywhere`。
- 分档规则（`data-title-size`，按标题视觉宽度：CJK/全角=2，其余=1）：

| 档位 | 视觉宽度 | 字号（现代浏览器 `cqw`） | 兜底（旧浏览器 `vw`） | 1920 宽实际 |
| --- | --- | --- | --- | --- |
| `xl` | ≤24 | `clamp(48px, 8.2cqw, 148px)` | `clamp(48px, 7vw, 140px)` | 148px |
| `lg` | ≤48 | `clamp(40px, 6.2cqw, 112px)` | `clamp(40px, 5.6vw, 112px)` | 112px |
| `md` | >48 | `clamp(32px, 4.4cqw, 80px)` | `clamp(32px, 4vw, 80px)` | 80px |

- 容器查询：`.df-ppt-cover { container-type: inline-size; }`；现代声明写在兜底声明之后（不支持 `cqw` 时自动回退到上一条 `vw` 声明）。
- 副标题：`clamp(20px, 2.2cqw, 42px)`（兜底 `2.4vw`），字重 500，颜色 `#d6e8ff`。
- 元信息（作者 · 日期 · 公司）：`clamp(15px, 1.5cqw, 26px)`（兜底 `1.6vw`），颜色 `#b9d0ec`，分隔点 `opacity:.65`。
- 额外键值面板：`clamp(13px, 1.15cqw, 20px)`（兜底 `1.2vw`），键 `#9db8d8`、值 `#eaf4ff` 字重 600；面板 `background: rgba(8,16,32,.55)`，支持时叠加 `backdrop-filter: blur(10px)`，边框 `color-mix(in oklab, var(--df-cover-accent) 28%, transparent)`。
- 文字对比度目标：标题 ≥ 15:1，副标题/元信息 ≥ 8:1（相对文字区实际底色），均高于 WCAG AA。

## 3. 三套科幻预设视觉规范

统一：深空暗底 + 冷色高光、Aurora 光晕、细颗粒/网格渐隐、右侧场景构图；标题区保持干净、高对比。

| 预设 | 主色板 | 场景元素（内联 SVG/JS 生成） | CSS 氛围 |
| --- | --- | --- | --- |
| `sci-fi-hud`（默认） | 底 `#02060f → #06152b`；强调 `#5cc8ff`；次强调 `#7c9cff` | 右侧同心 HUD 环与角度刻度、角标括号、星点、稀疏扫描带 | `@property --df-cover-angle` 缓慢旋转的 conic 环、Aurora 双光斑、细网格 `mask-image` 渐隐 |
| `sci-fi-orbit` | 底 `#030512 → #0a1230`；强调 `#7aa7ff`；次强调 `#a78bfa` | 右下大行星弧线与边缘高光、多层椭圆轨道、星图坐标刻度与星点 | Aurora 冷蓝/紫光斑、斜向扫描光带、星点微闪 |
| `sci-fi-circuit` | 底 `#020a0e → #051a1f`；强调 `#4fe3d0`；次强调 `#5cc8ff` | 正交+45° 折线电路走线、焊盘节点、面板分隔细线、角标 | 青绿 Aurora、沿走线方向的细扫描带、低对比网格 |

- 色板变量挂在 `.df-ppt-cover[data-bg='sci-fi-*']`：`--df-cover-bg-a/b`、`--df-cover-accent`、`--df-cover-accent-2`、`--df-cover-glow-a/b`；公共层只消费变量。
- 颜色书写顺序：先 hex/rgba 兜底，再用 `oklch()`/`color-mix()` 写现代值。
- 场景 SVG 的 `data-scene` 分别为 `hud` / `orbit` / `circuit`，与旧 `tech-*` 不再有独立样式；旧名由 `resolveCoverBackground` 映射到 `sci-fi-hud`。

## 4. 图片背景、状态与边界

- `data-bg="image"`：保留 `.df-ppt-cover-bg`（`object-fit:cover`），不渲染场景 SVG；`::before` 只保留很弱的 Aurora，`::after` 使用更强的左侧暗色渐变（起始 `rgba(2,6,15,.82)`）+ 底部暗角，保证标题/副标题可读。
- 缺 `subtitle`/`author`/`date`/`company`/`logo`：不渲染对应节点（沿用 T2 逻辑），不留空占位。
- 额外键很多：面板 `max-width:min(380px,38vw); max-height:30vh; overflow:auto`；极端内容滚动展示，不撑破封面。
- 标题区与场景：场景集中在右侧/右下，文字区最大 `72%` 宽，避免与 HUD 环/行星/电路重叠。

## 5. 响应式

- 断点 `@media (max-width: 720px)`：`padding` 降为 `24px 20px`；logo 高度 ≤ 40px；额外键值面板 `max-width:72%`、字号下限；标题保持 `clamp` 下限，不隐藏；场景允许裁切（SVG `preserveAspectRatio="xMidYMid slice"`）。
- 窗口高度较矮（如带演示工具栏的非全屏态）时，布局仍以内容垂直居中，场景裁切不影响文字。

## 6. 交互与动效

- 指针微交互（`attachCoverFx`）：鼠标在封面移动时更新封面上的 `--df-cover-mx/--df-cover-my`（0~1），驱动聚光位置与 SVG/光斑轻微视差（幅度 ≤ 12px）；rAF 节流；`pointerleave` 复位到 `0.5`；粗指针（`(pointer: coarse)`）与 `prefers-reduced-motion: reduce` 时禁用、不挂监听。
- CSS 动效（仅装饰层）：Aurora 漂移 18s、HUD 环旋转 36s、扫描带 9s、星点微闪 6s；均 `linear/ease-in-out infinite`，低对比、无闪烁频闪。
- `prefers-reduced-motion: reduce`：所有动画 `animation: none`，指针微交互禁用，仅保留静态场景。
- 导出态：`.df-ppt.is-exporting .df-ppt-cover *, .df-ppt.is-exporting .df-ppt-cover::before` 动画暂停（`animation-play-state: paused`），截图不因动画帧漂移；排版与静态视觉不变。
- 无点击/键盘交互新增；封面仍由既有 presenter 翻页、全屏、Esc 关闭控制。

## 7. 可访问性与导出一致性

- 装饰全部 `aria-hidden="true"`，文字语义保持 `h1` + `p` + 元信息容器；文字颜色对比满足第 2 节目标。
- 不靠颜色单独传达信息；封面本身为展示性静态页，不引入新交互控件。
- 不使用 `mix-blend-mode` 与重度 `filter: blur()` 作用于文字；光晕使用径向渐变；避免导出截图与浏览器显示明显不一致。
- 不加载外部字体/图片（`logo`/`background` 为用户提供资源）；场景均为内联 SVG + CSS，可随 `html-to-image` 截图进入 PPTX。
- 导出验证：演示态点击「导出 PPT」后打开生成的 `.pptx`，封面应包含完整背景场景与超大标题（无缺图/截断/模糊）。

## 8. 与方案/验收的对应

- 布局与层级 → `方案设计.md` 3.1/3.4、`验收清单.md` A1/A2。
- 字号与清晰度 → `方案设计.md` 3.2、`验收清单.md` B1-B3。
- 三套预设与图片背景 → `方案设计.md` 3.3/4.2、`验收清单.md` A2-A5。
- 动效/无障碍/导出 → `方案设计.md` 3.4/5.2、`验收清单.md` C3/C4。
