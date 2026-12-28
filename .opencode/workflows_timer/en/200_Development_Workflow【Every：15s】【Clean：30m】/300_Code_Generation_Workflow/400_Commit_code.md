# Commit code

1) Commit the code changes to the branch of the solution submitter's username `feature/<submitter-username>` (username from the solution submitter's git username, replacing whitespace and special characters with `-`); if currently on the default branch (e.g. `master` / `main`) or another branch, create/switch to that branch from the target branch first; never commit directly to the default branch.
2) Check `git status` / `git diff` first; commit only files related to this task; do not use `git add -A`.
3) Run the sensitive-information scan per `docs/learn/git仓库提交检查和提交事项.md`; `env/` must not be committed. If verification screenshots were generated (`.devflow/verify/<plan-name>/`), commit them too for display in the merge request description.
4) Use Chinese Conventional Commits: `type(scope): description`.
5) Confirm there are no unexpected changes before committing.
6) The git host provider, base branch and auto-merge flag are injected into prompt context and env vars (`DEVFLOW_GIT_PROVIDER` / `DEVFLOW_PIPELINE_BASE` / `DEVFLOW_PIPELINE_AUTO_MERGE` / `DEVFLOW_PIPELINE_BRANCH_USER`); adjust this prompt or add scripts in the same folder if your platform needs special handling.
