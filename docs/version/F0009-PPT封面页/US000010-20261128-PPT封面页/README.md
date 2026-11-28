# US000010-20261128-PPT封面页

- 特性编号：F0009
- 特性名称：PPT 封面页
- 需求：Markdown 进入 PPT 演示时，第一页单独做「封面页」——展示标题、副标题、作者、日期、公司、logo 等信息，并配科技风背景；其余页保持现有样式。
- 方案类型：功能增强（共享 markdown PPT 内核 + 两个消费方接线 + 示例）
- 关键设计：封面信息来自 Markdown 顶部 YAML frontmatter（有 `title` 即生成封面）；frontmatter 在普通预览与 PPT 中都不显示；背景为内置静态科技风预设，默认 `tech-blue`（六边形网格），另有 `tech-blue-grid`（蓝图网格 + 三角折线）、`tech-blue-orbit`（同心圆 / 雷达环）等，几何装饰用内联 SVG 真实 DOM（导出 PPT 也可见）；也可用 `background` 指定图片覆盖；封面同样参与「导出 PPT」。

## 封面写法（示例）

```markdown
---
title: 2026 年度技术规划
subtitle: 从单体到云原生
author: 张三
date: 2026-11-28
company: 某某科技
logo: assets/logo.png
background: tech-blue
version: v1.0
department: 平台研发部
---

# 1 正文第一个一级标题
...
```

- `title` 是触发条件：有 `title` 才生成封面。
- `subtitle/author/date/company/logo` 固定字段；缺哪个就不显示哪项。
- 除保留键外的任意键（如 `version`、`department`）在封面角落以 `key: value` 小字展示。
- `background` 取预设名走内置科技背景，取其它值按图片（URL 或相对当前 md 文件的路径）覆盖。

## 目录

| 文件 | 内容 |
| --- | --- |
| `01-需求分析.md` | 背景、目标、范围、验收标准 |
| `02-方案设计.md` | 现状、方案选择、详细设计、背景预设、接线、边界、影响面、风险 |
| `03-任务拆分.md` | 可执行任务与依赖 |
| `04-验收清单.md` | 验收项与结果 |
| `05-构建发布.md` | 测试、构建命令 |

## 变更历史

- 2026-11-28 初版：确定 YAML frontmatter 驱动封面、四字段 + 副标题 + logo + 任意额外键值、内置静态科技风背景预设、普通预览隐藏 frontmatter、`demo_ppt` 增加可运行的封面示例。
- 2026-11-28 增强：默认蓝色科技风 `tech-blue`，新增 `tech-blue-grid` / `tech-blue-orbit` 固定模式；几何装饰改为内联 SVG 真实 DOM（导出可见）；`demo_ppt/ppt` 提供三个英文命名样例 `cool-cover-blue/grid/orbit.md`。
