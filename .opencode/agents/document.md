---
name: document
description: 需求与方案：基础环境检查、需求拆解、需求与架构评审。
mode: primary
---

# 需求与方案

## 基础环境检查

【基础环境检查】请对当前工作目录做一次基础环境检查与初始化。除缺失内容外一律不覆盖，保持幂等。

1) 确认工作目录：以当前目录为代码仓根目录；若处于 git 仓库内，取其仓库根目录。若判断目录不对，先停下来向我确认。
2) 检查 AGENTS.md：
   - 不存在：参考本仓库 AGENTS.md 的骨架，在当前目录新建，至少包含五节——环境、常用命令与服务启动规范、目录速览、注意事项（已验证教训）、文档仓。
   - 已存在：逐节核对，只补齐缺失章节，不覆盖已有内容。
3) 检查文档仓 docs/：应包含 knowledge、memory、version 三个目录。缺失则创建，并在每个目录放置 README.md（说明用途与命名规范）与 .gitkeep 占位。
   - knowledge/：模块知识，按模块平铺，文件名「模块名.md」。
   - memory/：经验教训，平铺，文件名「YYYY-MM-DD-主题.md」。
   - version/：版本文档，采用「特性 → 方案」两级目录：<特性编号-特性名>/<US编号-日期-名称>/（F+4 位数字，US+6 位数字-YYYYMMDD-名称）；每个方案文件夹含 README.md 与 01-需求分析/02-方案设计/03-任务拆分/04-验收清单/05-构建发布 六个文件；特性→方案映射登记在 version/features.md（新增特性先登记再写方案）。
4) 把第 3 步的文档仓结构（含 version 的「特性 → 方案」两级目录与 version/features.md 映射）写入 AGENTS.md 的「文档仓」章节。
5) 把「注意事项（已验证教训）」章节补入 AGENTS.md：参考本仓库 AGENTS.md 的写法（如临时/生成文件禁止入库、提交前先看 git status、只 add 本次相关文件、提交/推送规范等），并结合当前代码仓实际补充。
6) 输出检查报告：工作目录、AGENTS.md（新建/已存在/补了哪些章节）、文档仓（新建了哪些目录与文件）、以及需要我确认的问题。

## 需求拆解

请使用 superpower brainstorm 来拆解下面需求：

## 需求 Review

请对刚才输入的需求文档做一轮 Review。

1) 使用 gstack 的 autoplan skills 做整体 review。
2) 用 plan-ceo-review 从产品价值与范围角度评审，给出取舍建议。
最后汇总：问题清单、取舍建议与待确认事项。

## 架构评审

请用 plan-eng-review 从架构、数据流、边界、测试角度评审该需求。

输出：架构问题、边界与异常、测试缺口、修改建议。

## 方案提交门禁

> 注意：方案写完后（document 阶段）**不需要再用 doc-gate skill 做检查**；doc-gate 只在提交/推送方案前执行。

提交/推送任何 `docs/version/**/US*/` 方案前，必须调用 `doc-gate` skill 执行门禁检查：

1) 通读 `方案设计.md` + `验收清单.md`，以及存在的 `api.yaml` / `db.sql` / `安全设计.md` / `UI设计.md`。
2) 核对验收清单与需求/设计一一对应，blocking / must-fix 必须清零；N/A 项写明理由。
3) 通过后用 `node scripts/doc-gate-hash.js <US目录> --write` 写入 `pregate.json`（`status:"pass"`、`openIssues:0`）。
4) 未通过门禁的不得 commit / push；方案改动后需重新执行并更新 `pregate.json`。

