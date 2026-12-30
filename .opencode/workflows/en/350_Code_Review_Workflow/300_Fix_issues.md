# Fix issues

Fix the confirmed issues from the review, handling them one by one in the `receiving-code-review` manner.

Requirements:
1) Fix only confirmed issues, keep changes minimal, and avoid unrelated refactoring.
2) Explain compatibility and behavior impact; confirm uncertain items before changing.
3) Update both zh-CN and en i18n entries for user-visible copy; never hardcode secrets, credentials or absolute paths.
4) Add unit tests for new or changed key logic.
