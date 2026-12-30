# Code review

Review each file against the checklist.

Requirements:
1) Follow the `requesting-code-review` and `gstack-review` processes.
2) For security-sensitive changes (permissions, auth, input validation, secrets, file paths, upload/download, etc.), also use `gstack-cso` and `security-review`.
3) For every issue, give `file:line`, reason, severity (blocker/major/minor) and a fix plan.
4) Check correctness, boundaries and errors, concurrency, performance, readability, test coverage, i18n and sensitive information.
5) Separate confirmed issues from items needing confirmation; list uncertain items for the user to confirm instead of making large changes on your own.
