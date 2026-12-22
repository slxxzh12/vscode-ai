# Push branch

1) Push to the branch of the solution submitter's username `feature/<submitter-username>` (username from the solution submitter's git username, replacing whitespace and special characters with `-`); if the current branch is not that branch, switch to/create it before pushing.
2) Do not force push and do not push directly to the default branch.
3) Check credentials according to `DEVFLOW_GIT_PROVIDER` or the `git remote` host; read credentials only from `env/` or local git credential helpers, never hardcode or echo them.
4) All descriptions pushed to Gitee must be in Chinese; descriptions pushed to GitHub / GitLab must be in English.
5) For custom push flows, edit this prompt or add a same-basename script in this folder (e.g. `500_Push_branch.js`); its path is appended to the prompt automatically.
