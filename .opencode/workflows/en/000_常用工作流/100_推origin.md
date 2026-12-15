Push to origin

Push the current branch to the origin remote (Gitee: https://gitee.com/wglj/devflow.git).

- First run git remote -v to confirm the origin URL.
- If the working tree has changes, check and commit according to docs/learn/git仓库提交检查和提交事项.md; commit only files related to this task.
- Push the current branch to origin; do not force push.
- Read credentials only from env/; never echo them.
- All descriptions pushed to Gitee must be in Chinese; README.zh-CN.md must be in Chinese.
- When done, echo the short commit hash and result.
