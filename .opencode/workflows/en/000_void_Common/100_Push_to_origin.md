Push to origin

Push the current branch to the origin remote.

- If the working tree has changes, check and commit according to docs/learn/git仓库提交检查和提交事项.md; commit only files related to this task.
- Do not compile, build, or run tests; after checking for secrets, commit and push directly.
- Push the current branch to origin; do not force push.
- Read credentials only from env/; never echo them.
- All descriptions pushed to Gitee must be in Chinese; README.zh-CN.md must be in Chinese.
- Chinese commit messages must be UTF-8: write the message to a UTF-8 (no BOM) file and run `git commit -F <file>`; do not pass Chinese directly as PowerShell command-line arguments (Windows PowerShell 5.1 may encode them as GBK/ANSI and cause garbled text on Gitee). Verify with `git log -1 --pretty=%s` after committing.
- When done, echo the short commit hash and result.
