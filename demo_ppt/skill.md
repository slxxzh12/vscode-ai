# Markdown 制作 PPT 的标题规范

# 1 适用范围

适用于本目录（`demo_ppt/`）中所有用于生成 PPT 的 Markdown 文件。

# 2 标题编号规范

## 2.1 数字编号

正文标题必须使用阿拉伯数字编号，采用 `1`、`1.1`、`1.2` 的层级格式；文档标题（封面）可不编号。

## 2.2 层级规则

文档标题用一级标题（`#`）且不编号，作为封面页；正文一级标题（`#`）使用 `1`、`2`、`3`……，二级标题（`##`）使用 `1.1`、`1.2`、`2.1`……，以此类推。PPT 按一级标题（`#`）切分页面。

## 2.3 书写格式

标题编号与标题文字之间用空格分隔；除文档标题、鸣谢等封面/附录外，正文不允许出现无编号的章节标题。

## 2.4 封面样式与信息

封面使用「文件名决定样式 + 首个章节写元信息」的推荐模板（**无 frontmatter**）：

```markdown
# 报告标题
汇报人：Sam Altman（山姆·奥特曼）
汇报时间：2026-12-16
部门：OpenAI 研究部（OpenAI Research）
小组：GPT 研究组（GPT Research Team）
版本：v1.0

# 1 正文第一章
...
```

### 2.4.1 第一个章节作为封面元信息

- 文档没有 frontmatter `title` 时，若正文首个一级标题章节包含至少一条「键：值」行（全角 `：` 或半角 `:` 均可），该章节会被解析为封面并从正文页中移除。
- 一级标题作为封面 `title`；`汇报人` → 作者、`汇报时间`/`日期` → 日期、`部门` → 单位、`小组` → 小组；其它键值行（如 `版本`、`地点`）在封面角落以 `key: value` 小字展示。
- 值为空的行被跳过；同一键多次出现以后出现的为准；章节内没有任何有效键值行时不会生成封面，仍按普通正文页展示。
- frontmatter 已有 `title` 的旧文档完全沿用原 frontmatter 封面逻辑，首章节不会被当作封面解析。

### 2.4.2 文件名决定封面样式

- 文件名（basename，忽略目录与扩展名，大小写不敏感）包含关键词即推断预设：
  - `red-hud` / `red-orbit` / `red-circuit` → 对应红色预设；
  - `hud` / `orbit` / `circuit` → 对应蓝色预设；
  - `mars` / `saturn` / `moon` / `comet`（或 `astro-mars` 等）→ 对应天文预设。
- 多个关键词同时命中时按固定优先级取第一个：`red-hud` > `red-orbit` > `red-circuit` > `hud` > `orbit` > `circuit` > `astro-mars` > `astro-saturn` > `astro-moon` > `astro-comet` > `mars` > `saturn` > `moon` > `comet`；无命中默认 `astro-mars`。
- 例如 `年度汇报-red-hud.md` → `sci-fi-red-hud`；`report_orbit.md` → `sci-fi-orbit`；`cool-cover-astronomy-mars.md` → `astro-mars`。
- 优先级：frontmatter `background` 显式值 > 文件名关键词 > 默认 `astro-mars`（对应模板 `cool-cover-astronomy-mars.md`）。

### 2.4.3 内置预设

均含深色底、Aurora 光晕、玻璃 HUD 与内联 SVG 场景：

- `sci-fi-hud`：蓝色深空 HUD，星点 / 斜向引擎网格 / 棱角面板线框 / 刻度尺 / 数据柱 / 角标 / 扫描光带；
- `sci-fi-orbit`：星际航行，行星弧线 / 多层轨道环 / 星图刻度；
- `sci-fi-circuit`：电路机械，电路走线 / 焊盘节点 / 面板细线；
- `sci-fi-red-hud`：红色 HUD（深红底 + 赤红/橙红强调），沿用 HUD 场景结构；
- `sci-fi-red-orbit`：红色轨道（深红底 + 绯红/橙红强调），沿用轨道/行星场景结构；
- `sci-fi-red-circuit`：红色电路（深红底 + 警报红/橙红强调），沿用电路场景结构；
- `astro-mars`（默认）：火星天文，红色行星圆盘 / 陨石坑纹理 / 沙尘光带；
- `astro-saturn`：土星天文，金色行星 / 倾斜光环 / 小卫星轨道；
- `astro-moon`：月球卫星，灰白月面 / 环形陨石坑 / 环绕轨道；
- `astro-comet`：彗星天文，明亮彗核 / 长尾光带 / 星点碎片。

### 2.4.4 frontmatter 兼容写法

仍支持用文档顶部的 YAML frontmatter 描述封面（旧文档无需修改）：

```markdown
---
title: 报告标题
subtitle: 副标题
author: Sam Altman（山姆·奥特曼）
date: 2026-12-16
company: OpenAI 研究部（OpenAI Research）
team: GPT 研究组（GPT Research Team）
logo: ../assets/logo.png
background: sci-fi-red-hud
version: v1.0
---

- `title` 是 frontmatter 封面触发条件：有 `title` 才生成 frontmatter 封面；正文第一个一级标题与 `title` 相同时会自动去掉重复标题。
- `subtitle`、`author`、`date`、`company`、`department`、`team`、`logo` 缺省则不显示；其余任意键在封面角落以 `key: value` 展示。
- `background` 显式指定时优先于文件名推断；旧预设名 `tech-blue` / `tech-blue-grid` / `tech-blue-orbit` / `tech-dark` / `tech-purple` / `tech-cyan` 自动映射为 `sci-fi-hud`；取其它非空值（URL 或相对当前 md 的路径）作为自定义背景图（不叠加场景装饰）。
- 无 `title` 但写了 `background` / `logo` 时，仍可与首个章节模板组合使用（样式与 logo 保留，首章节提供标题与元信息）。
- frontmatter 在普通预览与 PPT 中都不显示。

### 2.4.5 示例

- 蓝色 3 套（frontmatter 写法）：`demo_ppt/ppt/cool-cover-blue.md`、`cool-cover-grid.md`、`cool-cover-orbit.md`；
- 红色 3 套（文件名样式 + 首章节模板）：`demo_ppt/ppt/cool-cover-red-hud.md`、`cool-cover-red-orbit.md`、`cool-cover-red-circuit.md`；
- 天文 4 套（文件名样式 + 首章节模板）：`demo_ppt/ppt/cool-cover-astronomy-mars.md`、`cool-cover-astronomy-saturn.md`、`cool-cover-astronomy-moon.md`、`cool-cover-astronomy-comet.md`；
- 天文 + markdown_data 内容 4 套：`cool-cover-astronomy-mars-charts.md`（图表）、`cool-cover-astronomy-saturn-mermaid.md`（折线/饼图/表格）、`cool-cover-astronomy-moon-tables.md`（表头颜色）、`cool-cover-astronomy-comet-image.md`（图片）。

# 3 一页一观点

## 3.1 一个一级标题表达一个观点

每个一级标题对应一页（或一个章节页），只表达一个核心观点；标题尽量写成结论，而不是宽泛的分类名。

## 3.2 控制在一页内展示

正文用要点、表格或图表支撑该观点，避免大段文字堆叠，确保内容能在界面/投影的一页内完整展示，不跨页。

## 3.3 与 void PPT 生成对接

后续由 void ppt 生成功能按一级标题切分页面，因此一级标题的粒度应保持一致，便于自动排版与生成。

## 3.4 页面结构

每页统一按「结论式标题 + 支撑材料」组织：

- 标题即结论，一页只讲一个观点；
- 支撑材料优先用一张表、一组要点或一张图，不堆叠大段文字；
- 封面单独一页，正文每页对应一个一级标题，结尾收束一页；
- 内容必须在一页内完整展示，跨页说明该页观点过多，应拆分。

## 3.5 页面密度

- 一页不宜只有一个短句或一张小表，避免页面太空。
- 可将 2–3 个相关章节合并到一个一级标题下，用 1.1、1.2 等二级标题组织，让每页信息量饱满且仍围绕一个核心观点。

# 4 示例

```markdown
# 报告标题

# 1 评测是 Agent 的核心

## 1.1 为什么评测是核心

## 1.2 Agent 评测与模型评测的区别

# 2 三个核心评测指标

## 2.1 Outcome（结果）

## 2.2 Trace（过程）
```
