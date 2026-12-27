# Open a merge request

1) Open an MR/PR for the platform: Gitee API, GitHub `gh` CLI, GitLab `glab` CLI; source branch `feature/<submitter-username>` (`DEVFLOW_PIPELINE_BRANCH_USER`), target `DEVFLOW_PIPELINE_BASE` (default `master`).
2) Merge automatically via the platform API when `DEVFLOW_PIPELINE_AUTO_MERGE=1`; otherwise only open it and wait for review.
3) Read credentials only from `env/` or local git credentials; never hardcode or echo them; echo the link when done.
4) If verification screenshots exist (images under `.devflow/verify/<plan-name>/` or `DEVFLOW_VERIFY_SHOTS_DIR`), append a "## 验证截图" section to the MR/PR description with Markdown image references so they are visible at a glance on the merge request page.
