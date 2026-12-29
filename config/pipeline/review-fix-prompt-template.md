# 代码修复任务

你正在代码仓 `{{codeDir}}` 中工作，请根据下面的信息完成代码修复并推送到原合并请求的源分支。

## 基本信息

- 方案：{{us}}
- 合并请求：{{mergeUrl}}
- 源分支：{{sourceBranch}}
- 目标分支：{{baseBranch}}
- 修复类型：{{kindLabel}}

## 需要处理的内容

{{details}}

## 执行要求

1. 先执行 `git fetch origin`，再切到源分支 `{{sourceBranch}}`（本地不存在则基于 `origin/{{sourceBranch}}` 创建；已存在则拉取并快进/对齐到 `origin/{{sourceBranch}}` 最新）。
2. 修复类型是「冲突」时：执行 `git merge origin/{{baseBranch}}`（或 `git rebase origin/{{baseBranch}}`）合入目标分支最新代码，逐个解决冲突并保留双方合理改动；不要丢弃目标分支的新改动。
3. 修复类型是「Review 意见」时：按每条意见对应的文件与代码行修改代码，确保满足评审意见并保持现有结构与风格；若意见本身不合理或无法实现，在最终回复中说明原因，不要做无关改动。
4. 完成后运行项目规定的测试/构建/类型检查等命令验证，有失败先修复。
5. 只提交本次修复相关改动（先看 `git status` / `git diff`，不要 `git add -A` 一把梭）；按仓库提交规范提交（中文 Conventional Commits：`type(scope): 描述`），并按 `docs/learn/git仓库提交检查和提交事项.md` 做敏感信息扫描，`env/` 不得入库。
6. 把提交 push 到原源分支 `{{sourceBranch}}`（`git push origin HEAD:{{sourceBranch}}`，不要强推，不要推送到目标分支，不要合并合并请求）。
7. 完成后在最终回复中简要说明：解决/修改的文件、验证结果、提交号；不要回显任何令牌/密钥。
