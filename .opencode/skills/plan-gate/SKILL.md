---
name: plan-gate
description: Use when about to git push a 方案/plan under docs/version (US*), or when asked to gate/review a 方案 before push. Runs the 需求设计→需求Review workflow and blocks push until every issue is resolved.
---

# Plan Gate（方案推送前门禁）

## 核心原则

方案未通过「需求设计 + 需求Review」不得 push。**唯一通过标准是问题清零**，不看时间、不看改动大小。规范正文见 `docs/learn/方案提交评审工作流.md`（唯一事实源）。

## 审查对象（必读，不是只看 diff）

- 目标：`docs/version/<特性>/US*/` 下的**方案文档**，逐份通读审查，而不是只看代码改动或只看摘要。
- 基础 2 个（固定必需）：`方案设计.md`、`验收清单.md`；分层按需：`api.yaml`（接口）、`db.sql`（数据库）、`安全设计.md`（安全）、`UI设计.md`（UI）。
- 目标范围：
  - 用户指定了 US 目录 → 只审该目录；
  - 否则 → 审本次 push 范围内变更的 US 目录（口径与 `.githooks/pre-push` 一致：`git diff --name-only <remote_sha>..<local_sha>` 里 `docs/version/*/US*/` 的目录）。
- 审查结论必须**落回这些文件**（缺项补写、错误改正），不能只在聊天里说。

## 审查要点（按文件）

**基础文件（固定必需）：`方案设计.md`、`验收清单.md`；分层文件（涉及才加）：`api.yaml`、`db.sql`、`安全设计.md`、`UI设计.md`。**

| 文件 | 重点 |
| --- | --- |
| `方案设计.md` | 需求背景/范围（含不做）清晰；现状落点与行号准确；方案对比与取舍；数据/接口/边界/风险；任务拆分可执行；构建发布符合规范；与代码一致；无敏感信息 |
| `验收清单.md` | 每项可勾选、可复现；覆盖正向/负向/边界 |
| `api.yaml` | 涉及接口时必须存在；OpenAPI 3 合法；接口细节不散落在 md |
| `db.sql` | 涉及数据库/表结构时必须存在；DDL/迁移可执行、与方案一致 |
| `安全设计.md` | 涉及鉴权/权限/输入/密钥/网络等时必须存在且单独成文 |
| `UI设计.md` | 涉及界面/交互时必须存在且单独成文；布局/组件/状态/交互/响应式/可访问性齐全 |

发现的每一项都要分类：**blocking / must-fix / nit**。blocking 与 must-fix 必须清零；nit 可记 TODO 但要写明位置。

### 文档分层规范（强制）

- 基础文件：`方案设计.md` + `验收清单.md`；缺任一 = blocking。
- 接口设计 → `api.yaml`（OpenAPI 3）；涉及接口才建；md 只引用，不写接口细节。
- 数据库 → `db.sql`（DDL/迁移）；涉及库表才建；md 只引用。
- 安全 → `安全设计.md`；涉及安全才建，单独成文，不散落其他 md。
- 界面/交互 → `UI设计.md`；涉及 UI 才建，单独成文（布局、组件、状态、交互、响应式、可访问性），不散落其他 md。
- `planHash` 覆盖基础文件 + 存在的分层文件。

## 何时使用

- 新建/修改 `docs/version/<特性>/US*/` 后，准备 `git push` 之前。
- 用户说：提交方案 / 推送方案 / 评审方案 / 过门禁 / PrePush gate。
- 不用于：纯代码修复、运行时数据、非 US 的临时草稿（这些按 `docs/learn/git仓库提交检查和提交事项.md`）。

## 工作流（按顺序，缺一不可）

| 阶段 | 默认执行的 skill | 做什么 | 通过标准 |
| --- | --- | --- | --- |
| 1 需求设计 | `brainstorming` | 通读目标 US 的 `方案设计.md`（含需求背景/范围）与 `验收清单.md`，核对问题、目标用户、范围（含不做）、约束、备选方案与取舍、验收标准；缺漏补写回 `方案设计.md` | 无未决需求/设计问题；范围与备选决策有记录 |
| 2 需求Review | `plan-ceo-review` + `plan-eng-review`（有 UI 加 `plan-design-review`；面向开发者加 `plan-devex-review`） | 通读 `方案设计.md` + `验收清单.md` + 存在的分层文件，从价值/范围与工程可行性/边界/测试/发布反查漏洞；发现分类回填对应文件 | 0 个 blocking / must-fix；所有发现回填文档 |
| 3 复评 | 受影响阶段重跑 | 修改后再评 | 无新增问题 |
| 4 记录 | — | 写 `pregate.input.json`（含 `requiredSkills`/`appliedSkills`）并 `--write` 生成 `pregate.json` | `status=pass`、`openIssues=0`、必需 skill 全部 applied |

- 想一条命令跑「需求Review」：用 `autoplan`（仍以「问题清零」为唯一通过标准）。
- 团队若把「需求设计/需求Review」换成别的 skill，只改上表对应行；规则不变。
- 「建议/可选」项可保留为 TODO 并记录在 `方案设计.md`；**blocking / must-fix 必须清零**。

## 通过标记

1. 每跑完一个阶段/skill，记录一条应用记录：`{ skill, status, at, evidence, note|reason }`。`status` 取 `pass` 或 `N/A`（`N/A` 必须带非空 `reason`）；`evidence` 用该 skill 结论摘要（如「0 blocking/must-fix」）的 sha256，避免写死照抄。
2. 把 `requiredSkills`（默认 `["brainstorming","plan-ceo-review","plan-eng-review"]`，有 UI 追加 `plan-design-review`、面向开发者追加 `plan-devex-review`）与 `appliedSkills` 写入 `<US目录>/pregate.input.json`。
3. 执行（**不要手写 pregate.json**）：

```
node scripts/plan-gate-hash.js <US目录> --write
```

脚本读取 `pregate.input.json`、计算 `planHash`、写 `pregate.json`。**缺必需 skill 时 `status=incomplete` 且退出码非 0**，必须补做对应 skill 后重跑。

生成的 `pregate.json`：

```json
{
  "status": "pass",
  "reviewedAt": "YYYY-MM-DDTHH:mm:ss",
  "requiredSkills": ["brainstorming", "plan-ceo-review", "plan-eng-review"],
  "appliedSkills": [
    { "skill": "brainstorming", "status": "pass", "at": "YYYY-MM-DDTHH:mm:ss", "evidence": "<sha256>" },
    { "skill": "plan-ceo-review", "status": "pass", "at": "YYYY-MM-DDTHH:mm:ss", "evidence": "<sha256>" },
    { "skill": "plan-eng-review", "status": "pass", "at": "YYYY-MM-DDTHH:mm:ss", "evidence": "<sha256>" }
  ],
  "stages": { "需求设计": "pass", "需求Review": "pass" },
  "openIssues": 0,
  "planHash": "<sha256>",
  "planDir": "docs/version/<特性>/<US>"
}
```

- `planHash` = `方案设计.md` + `验收清单.md` + 存在的 `api.yaml`/`db.sql`/`安全设计.md`/`UI设计.md`/`pipeline.json`（固定顺序、去掉 CR）的 sha256；文档一旦改动就对不上 → 标记失效，必须重跑后重新 `--write`。
- 校验（pre-push 与代码生成流水线共用）：`node scripts/plan-gate-hash.js <US目录> --check`，要求标记有效 + `openIssues=0` + planHash 匹配 + 必需 skill 已应用。代码生成流水线在**执行前**拦截不合格方案，并在方案目录提交 `plan-gate-failed.json`。
- 标记随方案提交，不含任何敏感信息。

## 红线（出现即停止，不得 push）

- 有任一 blocking / must-fix 未解决。
- 只写 `pregate.json` 而没实际执行工作流。
- 以「时间紧 / 改动小 / 下次补」跳过。
- N/A 未写明理由。

| 借口 | 事实 |
| --- | --- |
| 方案很简单，不用评 | 简单方案也有需求与边界漏洞 |
| 先 push 再补 review | gate 就是为了阻止这个顺序 |
| 评审意见只是建议 | blocking / must-fix 必须清零 |

## 结果汇报

执行完向用户汇报：各阶段通过/不通过、仍存在的开放问题清单、是否写入 `pregate.json`。**未 PASS 时明确说「不得 push」**。
