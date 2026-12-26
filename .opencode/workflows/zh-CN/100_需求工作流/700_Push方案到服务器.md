Push 方案到服务器

把本次新增/修改的方案推送到方案仓远端服务器：

1) 确认当前位于方案仓 Git 仓库，执行 `git remote -v` 确认推送目标（origin）。
2) 确认待推送方案已通过 `600_方案提交门禁`（`docs/version/<特性>/US*/` 下存在有效 `pregate.json`，`status:"pass"`、`openIssues:0` 且 `planHash` 与方案正文一致）；未通过门禁不得提交/推送。
3) 查看 `git status` / `git diff`，只暂存本次方案相关文件（对应 US 目录及需要的 `docs/version/features.md`），不要 `git add -A`，不提交临时文件、日志、敏感信息与 `env/`。
4) 按 `docs/learn/git仓库提交检查和提交事项.md` 做提交前检查，凭据只从 `env/` 读取且不要回显；提交信息简洁说明单一方案变更（如 `docs(plan): 新增 US000001 ...`）。
5) 推送当前分支到远端（`git push origin <当前分支>`），不要强推、不改写历史；推送到 Gitee 的描述用中文。
6) 完成后回显提交短哈希与推送结果。
