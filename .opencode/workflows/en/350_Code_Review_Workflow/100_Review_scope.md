# Review scope

Determine the scope of this code review first: use `git status` / `git diff` (compare with the target branch when needed) to list added and modified files, key functions and line numbers.

Requirements:
1) Describe the purpose of the change, affected modules and call chains.
2) Read `.opencode/rules/` and the repository AGENTS.md first to learn the mandatory constraints.
3) List the review checklist and risk points (permissions, input validation, paths, upload/download, secrets, concurrency, compatibility).
