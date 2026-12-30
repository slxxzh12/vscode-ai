# Push code to branch

1) Before committing, confirm and remind the user: commit and push to the branch of the solution submitter's username `feature/<submitter-username>` (username from the solution submitter's git username, replacing whitespace and special characters with `-`); if you are on the default branch (e.g. `master` / `main`) or another branch, create and switch to that branch from the target branch first; never commit directly to the default branch.
2) Check `git status` / `git diff` first; commit only files related to this task; do not use `git add -A`.
3) Run the sensitive-information scan per `docs/learn/git仓库提交检查和提交事项.md`; `env/` must not be committed.
4) Use Chinese Conventional Commits: `type(scope): description`.
5) Confirm there are no unexpected changes before committing.
6) Do not force push and do not push directly to the default branch.
7) All descriptions pushed to Gitee must be in Chinese; all descriptions pushed to GitHub must be in English.
