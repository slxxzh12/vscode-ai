# Open a merge request

1) Directly open the merge request via the remote API (MR on Gitee, PR on GitHub) from the current user branch `feature/<username>` targeting the configured base branch; do not merely output manual steps.
2) If auto-merge is enabled (default), continue calling the API to merge it automatically (Merge commit) after the MR/PR is created; only open the MR/PR and wait for manual review when auto-merge is disabled in config.
3) Read credentials only from `env/` (e.g., `env/gitee-release.ini`); never hardcode or echo them.
4) Echo the MR/PR link and merge result when done.
