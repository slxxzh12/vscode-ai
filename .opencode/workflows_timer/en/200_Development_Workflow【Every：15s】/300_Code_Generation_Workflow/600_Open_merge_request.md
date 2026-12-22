# Open a merge request

1) Determine the platform from `DEVFLOW_GIT_PROVIDER` (or the `git remote -v` host): Gitee uses the Gitee API, GitHub uses `gh` CLI, GitLab uses `glab` CLI; for other/custom platforms edit this prompt or add a same-basename script in this folder (e.g. `600_Open_merge_request.js`); its path is appended to the prompt automatically.
2) Use `DEVFLOW_PIPELINE_BASE` (default `master`) as the target branch and `feature/<submitter-username>` from `DEVFLOW_PIPELINE_BRANCH_USER` as the source branch; open a PR/MR and record its link.
3) Read credentials only from `env/` (e.g. `env/gitee-release.ini`) or local git credential helpers; never hardcode or echo them.
4) `DEVFLOW_PIPELINE_AUTO_MERGE` (pipeline auto-merge config, 1=on) controls whether the platform merge API is called; when off, stop at the PR/MR and wait for manual review.
5) Echo the PR/MR link when done.
