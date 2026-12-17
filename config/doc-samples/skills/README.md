# Skills

本目录是**技能仓库**，存放可被 AI 或团队成员直接复用的能力说明。

## 放什么

- 每个技能一个目录：`<skill-name>/SKILL.md`，例如 `api-joint-debug/SKILL.md`。
- `SKILL.md` 必须以 YAML frontmatter 开头，含 `name`、`description`。
- 正文写清：适用场景、输入、前置条件、可执行步骤、输出格式与检查清单。

## 不放什么

- 长期领域知识 → 放 `docs/knowledge/`（知识库）。
- 团队流程规范 → 放 `docs/learn/`（工作流）。
- 强制约束与红线 → 放 `.opencode/rules/`（规则）。

## 归档与命名

- 技能目录名用小写短横线命名；技能需要脚本或资料时放在该技能目录内。
- 步骤必须可执行，不写「根据情况处理」这类空话。
- `demo/` 为初始化示例，可整体删除。

写法细则见本目录 `demo/README.md`。
