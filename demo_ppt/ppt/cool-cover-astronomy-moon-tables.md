# 月球表头样式样例
汇报人：Yann LeCun（杨立昆）
汇报时间：2026-12-16
部门：Meta AI 基础研究部（Meta AI Research）
小组：Llama 开源组（Llama Open Team）
版本：v1.0

# 1 表头颜色示例

在表格上一行加 `df-table` 注释，可设置表头背景色和文字色。颜色支持预设名或自定义色值。

## 1.1 默认表头

| 名称 | 状态 | 负责人 |
| --- | --- | --- |
| 默认样式 | 正常 | 用户A |

## 1.2 蓝色（预设）

<!-- df-table head-bg=blue -->

| 名称 | 状态 | 负责人 |
| --- | --- | --- |
| 蓝色表头 | 正常 | 用户A |
| 文字自动使用白色 | 正常 | 用户B |

## 1.3 灰色（预设）

<!-- df-table head-bg=gray -->

| 名称 | 状态 | 负责人 |
| --- | --- | --- |
| 灰色表头 | 正常 | 用户A |

## 1.4 暗红色（预设）

<!-- df-table head-bg=darkred -->

| 名称 | 状态 | 负责人 |
| --- | --- | --- |
| 暗红色表头 | 正常 | 用户A |

## 1.5 自定义背景色

<!-- df-table head-bg=#2f6feb -->

| 名称 | 状态 | 负责人 |
| --- | --- | --- |
| 自定义 #2f6feb | 正常 | 用户A |

## 1.6 同时自定义文字颜色

<!-- df-table head-bg=#f59e0b head-color=#111827 -->

| 名称 | 状态 | 负责人 |
| --- | --- | --- |
| 橙色背景 + 深色文字 | 正常 | 用户A |

## 1.7 和宽度一起用

<!-- df-table width=80% head-bg=darkblue head-color=white -->

| 名称 | 状态 | 负责人 | 备注 |
| --- | --- | --- | --- |
| 80% 宽 + 深蓝表头 | 正常 | 用户A | 可组合多个属性 |
| 百分比宽度 | 正常 | 用户B | 表头颜色独立配置 |

# 2 颜色预设

可用预设：`blue`、`darkblue`、`gray` / `grey`、`darkred`、`red`、`green`、`orange`、`purple`、`black`、`white`。

自定义颜色：`#1e40af`、`#4b5563`、`rgb(30, 64, 175)`、`hsl(220, 70%, 35%)` 等。

---

本样例使用月球卫星天文封面（文件名含 `astronomy` 与 `moon`），内容复制自 `markdown_data/table-header-color-sample.md`。
