# Implement

1) First switch to the corresponding target branch: use the user-configured target branch (if the user's target branch is `develop`, switch to `develop`; if `master`, switch to `master`) and pull its latest code; do not assume the default branch. **The pull must succeed**: if local uncommitted/untracked changes exist, `git stash push -u` them first; if local unpushed commits exist, create a backup branch `backup/auto-pull-<branch>-<timestamp>`; then `git fetch origin <branch>` and `git checkout -f -B <branch> FETCH_HEAD` + `git reset --hard FETCH_HEAD`. Never skip the pull because of local changes or commits.
2) Read the corresponding US plan under `docs/version`: `方案设计.md`, `验收清单.md` (and existing `api.yaml`/`db.sql`/`安全设计.md`/`UI设计.md`); clarify scope, acceptance criteria and constraints; if ambiguous, stop and confirm instead of guessing.
3) Implement according to the implementation plan and acceptance checklist; prefer the `developer` / `gitee_developer` agent.
4) Follow the repository's existing structure and conventions; never hardcode absolute paths or sensitive data.
5) Change only code relevant to this task; avoid unrelated refactoring.
6) Self-check when done: does the change cover the acceptance checklist? Any missed branches/boundaries?
