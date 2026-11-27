# US000004-20261127-作业队列倒序筛选与保留

- 特性编号：F0004
- 特性名称：作业队列管理
- 需求：定时任务页「任务队列」页签（`t_sched_job` 作业记录）中，所有作业按创建时间倒序展示；可按状态筛选且统计数字跟随筛选；展示 `uniqueKey`；已结束作业按可配置的保留天数自动清理，默认保留 90 天（按 `lastUpdateTime` 计算）。另按 Kafka 语义补齐 topic/partition 概念：topic 固定 `scheduler.jobs`，partition 数可配（如 16/32/64，即并行队列数），AI 任务可手动指定 partition；支持手动调整优先级 `weight`，领取顺序 `weight DESC, createTime ASC, lastUpdateTime ASC`；`createTime` 晚于当前时间的作业不领取，到点后执行（延迟队列）。
- 方案类型：功能增强（前后端）

## 目录

| 文件 | 内容 |
| --- | --- |
| `01-需求分析.md` | 背景、目标、范围、验收标准 |
| `02-方案设计.md` | 现状、方案选择、详细设计、国际化、边界情况、影响面 |
| `03-任务拆分.md` | 可执行任务与依赖 |
| `04-验收清单.md` | 验收项与结果 |
| `05-构建发布.md` | 测试、构建命令 |

## 变更历史

- 2026-11-27 初版：确认采用「后端为准」方向（排序/筛选/统计在后端统一，保留天数存 `t_sched_config`，复用现有 6 小时定时器清理）；默认保留 90 天，可手动调整。
- 2026-11-27 追加：按 Kafka 语义补齐 topic/partition 与优先级——topic 固定、partition 数可配、任务可指定 partition、任务与排队作业均可调 `weight`，同 `weight` 先到先执行；保留期改按 `lastUpdateTime` 计算，领取排序加 `lastUpdateTime` 兜底。
- 2026-11-27 追加：领取时校验 `createTime <= now`，未来时间的作业不执行、到点后领取，形成延迟队列效果。
