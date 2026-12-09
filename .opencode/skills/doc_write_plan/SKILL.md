---
name: doc_write_plan
description: >-
  Use when turning a requirement or idea into a 方案/US plan under docs/version —
  e.g. 用户说「写需求 / 出方案 / 写方案 / 登记特性 / 建方案目录 / 把需求变成方案」时。
  只覆盖创作与自查；方案推送前仍需 plan-gate 评审门禁。
---

# Plan Author（需求 → 方案创作）

## 核心原则

- **创作才用本 skill**：从一条需求产出 `docs/version/<特性>/US*/` 下的方案文档初稿并自查。
- **推送前门禁另有其人**：写完不算通过，push 前必须走 `plan-gate`（需求设计→需求Review→`pregate.json`）。
- **规则事实源不搬家**：结构/评审规范以 `docs/learn/方案提交评审工作流.md` 与 `AGENTS.md` 为准；本 skill 是创作流程的自动化入口与清单，两者冲突时以 docs/AGENTS 为准。
- **先登记特性，再建目录，再写文档**；验收清单必须与设计一一对应。

## 何时使用

- 用户要把需求/想法写成方案、问「出一份方案」「写需求」。
- 需要新建 `docs/version/<F####-特性>/<US######-YYYYMMDD-名称>/` 并落文档。
- 不用于：纯代码修复、运行时数据、已在评审阶段的方案（那时直接 `plan-gate`）。

## 创作步骤（按顺序）

1. **澄清需求**（用 `brainstorming`，一次只问一个问题、数字选项）：要解决什么问题、给谁用、范围（含「不做」）、约束、成功标准。

2. **登记特性编号**：读 `docs/version/features.md`。
   - 新特性：分配下一个 `F`+4 位数字（如 `F0015`），追加一行（特性编号 / 方案目录 / 名称 / 说明）。
   - 已有特性：复用其编号，方案目录追加进该行。

3. **建 US 目录**：`docs/version/<F####-特性名>/<US######-YYYYMMDD-名称>/`
   - `US`+6 位数字（全局递增，如 `US000019`）；日期用当地时间 `YYYYMMDD`（流水线 `server/pipeline/us-detect.js` 的 `US_RE` 依赖此前缀）。
   - 可选追加标记（**必须全角冒号**，Windows 目录名不能含半角 `:`）：
     - `【TraceId：<标识>】` → 任务 traceId（建议显式写）。
     - `【Timer：YYYYMMDDHHmm[ss]】` → 定时执行时间（本地时间）。
   - 示例：`US000019-20261209-功能名【TraceId：US000019】【Timer：202612092000】/`

4. **写基础两文件**（固定必需）：
   - `方案设计.md`：需求背景/范围（含不做）→ 现状落点（**文件:行号**）→ 方案对比与取舍 → 数据/接口/边界/风险 → **流程设计**（多步流程/调用时序/状态机/交互时，用 Mermaid 画流程图/时序图/状态图，不能只用文字带过）→ 任务拆分（可执行）→ 构建发布 → 变更历史；末尾用「验收对应」表把每条验收映射到设计点/任务。
   - `验收清单.md`：每项**可勾选、可复现**，覆盖正向/负向/边界，且与设计条目一一对应。
   - 两条优先级：设计在先、验收在后，任何「验收项无对应设计」或「设计点无验收」都要补齐。

5. **按需设计产物**（涉及才做，不涉及不做；细节进对应分层文件/图，`方案设计.md` 只引用）：
   - **数据库设计** → `db.sql`：表结构/字段/类型/主键/索引/约束 + DDL 或迁移脚本；涉及数据模型/表结构才建。
   - **接口设计** → `api.yaml`（OpenAPI 3）：路径/方法/入参/出参/错误码；涉及接口才建。
   - **流程设计** → 在 `方案设计.md` 的「总体设计/流程」用 **Mermaid** 画 **流程图 / 时序图 / 状态图**（多步流程、调用时序、状态机、交互流程）；涉及流程/多步逻辑就**必须**画图，不能只用文字描述。
   - 鉴权/权限/密钥/输入/网络 → `安全设计.md`
   - 界面/交互 → `UI设计.md`（布局/组件/状态/交互/响应式/可访问性）
   - 注：`db.sql`/`api.yaml`/`安全设计.md`/`UI设计.md` 是被门禁 planHash 覆盖的分层文件；流程图放 `方案设计.md` 内（Mermaid），不另建文件。

6. **自查**（见下），完成后交接 `plan-gate`。

## 自查清单

- [ ] `docs/version/features.md` 已登记或复用特性编号
- [ ] 目录名 `US`+6 位数字-`YYYYMMDD` 开头；标记用全角冒号
- [ ] `方案设计.md` 含：背景/范围(含不做)/落点(带行号)/方案取舍/边界风险/流程设计/任务拆分/构建发布/变更历史
- [ ] `验收清单.md` 每项可复现、覆盖正/负/边界，且与设计一一对应（有「验收对应」）
- [ ] **涉及数据库**：`db.sql` 表结构/字段/索引/约束/迁移齐全且与设计一致
- [ ] **涉及接口**：`api.yaml`（OpenAPI 3）覆盖全部接口、入参/出参与错误码
- [ ] **涉及流程/多步/时序/状态**：`方案设计.md` 有 Mermaid 流程图/时序图/状态图，且与验收项对应
- [ ] 涉及安全/UI 时已建 `安全设计.md`/`UI设计.md`，细节未散落在 md
- [ ] 无敏感信息（令牌/口令/密钥/带凭据 URL 只用占位符）、无写死绝对路径/用户名
- [ ] 需要 i18n 的文案已规划（中英一并）
- [ ] 已生成校验标记 `pregate.json`（`--check` 通过：status=pass、openIssues=0、planHash 匹配）
- [ ] `pregate.json` 的 `appliedSkills`（或 `requiredSkills`）含 `doc_write_plan`，可确认由标准 skill 生成

## 生成校验 json（收尾，必做）

文档写完不算完成。必须通过 `plan-gate` 跑完「需求设计 → 需求Review（问题清零）」，**再由脚本生成校验标记 `pregate.json`（禁止手写）**：

```
node scripts/plan-gate-hash.js <US目录> --write
node scripts/plan-gate-hash.js <US目录> --check   # 必须输出 OK
```

- **写入「用标准 skill 生成」的凭据**：在同目录的 `pregate.input.json` 里，除评审 skills 外，把创作 skill 也记上，再 `--write`：
  - `requiredSkills` 追加 `"doc_write_plan"`（强制：缺它则 status=incomplete，无法通过）
  - `appliedSkills` 追加 `{ "skill": "doc_write_plan", "status": "pass", "at": "<本地时间>", "evidence": "<自检结论/文档清单的 sha256>" }`
  - 这样生成的 `pregate.json` 的 `requiredSkills`/`appliedSkills` 就带上 `doc_write_plan`，可据此确认「这个方案是用标准 skill 生成的」。
- `pregate.json` 是方案的校验标记，必须满足：`status=pass`、`openIssues=0`、`planHash` 与正文一致（覆盖 `方案设计.md`+`验收清单.md`+存在的 `api.yaml`/`db.sql`/`安全设计.md`/`UI设计.md`/`pipeline.json`）、必需 skill 已 applied。
- 文档之后再改，`planHash` 即失效 → 重跑评审并 `--write`。
- 校验未通过 = 方案未完成，不得 push。

## 交接

> 文档已就绪并通过校验（`pregate.json`）。提交/push 时 `.githooks/pre-push` 会再 `--check` 校验；要 push 就说「推送方案」，走 `plan-gate` 的推送门禁。

## 常见错误（Red Flags，出现即返工）

- 先写文档、后登记特性 → 编号冲突/漏映射。
- 目录名用了半角冒号 → Windows 建不出来。
- 验收清单空泛/不可复现，或与设计对不上。
- 涉及表结构/接口/流程，却没给 `db.sql` / `api.yaml` / Mermaid 流程图，只用文字带过。
- 接口细节写进 `方案设计.md` 而不是 `api.yaml`；DB 写进 md 而不是 `db.sql`。
- 只有文档、没生成 `pregate.json`（或手写/`--check` 不过）→ 方案未完成。
- `pregate.json` 里没有 `doc_write_plan` 记录 → 无法证明是用标准 skill 生成。
- 写完就直接 push，跳过 `plan-gate`。
- 把真实令牌/绝对路径写进文档。
