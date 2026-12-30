# Check tasks

The bundled script `100_Check_tasks.js` scans plan directories by the configured detection start date:

1. Fetch pipeline repos (`GET /api/pipeline/pipelines`); process codegen repos with `config.watch && config.autoDev`.
2. Force-sync the docs repo to the latest remote branch (pulling must succeed; never skip it just because local changes or unpushed commits exist):
   - `git fetch origin <baseBranch>`;
   - if the worktree has uncommitted or untracked changes, auto `git stash push -u -m "devflow-auto-pull <timestamp>"` to keep them (never blocks the pull);
   - if local unpushed commits exist, auto-create a backup branch `backup/auto-pull-<branch>-<timestamp>`;
   - then `git checkout -f -B <baseBranch> FETCH_HEAD` + `git reset --hard FETCH_HEAD`, aligning the worktree with the remote tip.
3. Use `config.detectStartDate` (fallback to today's local date when empty) and list all plan directories under `solutionDir` (supports `F####-.../US.../` and `US.../`).
4. Parse the date from the plan directory name (`US######-YYYYMMDD-...`; legacy `YYYY` year means `YYYY0101`); keep only plans with date `>= detection start date` (invalid names are skipped).
5. Read `<plan>/void.done` and `<plan>/void.doing`: if `void.done` contains a `status=success` line the plan is done and skipped; if `void.doing` exists the code is done and a merge request is being monitored, so codegen is skipped too.
6. Read the pipeline state (`GET /api/pipeline/state?id=<id>`): `pending` / `running` are skipped (no duplicate work). Every other incomplete item (including failed ones) is processed once the 60-second cooldown has elapsed. **Completion is determined only by `status=success` in `void.done`, not by failed/success state.**
7. For remaining plans call `POST /api/pipeline/run {id, us}` one by one (no `head` sent, no `.devflow-offset` written).
8. If the plan already has a previous agent session (from the previous job result `agentSessionId` or the job log directory's `<jobId>.session`), the server **does not add a new job to the task queue**: it resumes the original session with that `sessionId`, reads the unfinished workflow progress (`workflow-state.json` / logs), and sends the corresponding step prompt into the session to continue, updating state and `void.done` as usual. Only plans with no session yet get a new task.
9. First-time plans: the server creates a one-off task (copies `300_Code_Generation` steps into `workflows_timer_subtask/<repoId>/<US>/<timestamp>_<hash>/` with a generated task prompt) and adds a `codegen` job to the task queue (serial per repo); resumed-session execution does not enter the task queue.
10. Merge monitor: each cycle calls `POST /api/pipeline/merge-monitor/scan` to scan merge request URLs recorded in `<plan>/void.doing` (written after opening a merge request with `autoMerge=false`):
    - when a conflict with the target branch is detected, an AI conflict-fix task is enqueued (merge target branch, resolve conflicts, push back to the source branch);
    - when the merge request is detected as merged, `void.done` is written (`status=success`, `mergeStatus=merged`) and `void.doing` is removed.

The script is triggered every 15 seconds by `workflow-timer-sync` as a `type=shell, noAi` task; its output is not fed back to AI.
With `enqueue=false` (dry run) it only prints planned actions and does not call `/api/pipeline/run` or the merge monitor scan.
