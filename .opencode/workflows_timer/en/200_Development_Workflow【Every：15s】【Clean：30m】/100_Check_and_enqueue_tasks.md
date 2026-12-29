# Check new plans and add codegen tasks (pure script, no AI)

The bundled script `100_Check_and_enqueue_tasks.js` scans plan directories by the configured detection start date:

1. Fetch pipeline repos (`GET /api/pipeline/pipelines`); process codegen repos with `config.watch && config.autoDev` and review repos with `config.reviewMonitor`.
2. Force-sync the docs repo to the latest remote branch (pulling must succeed; never skip it just because local changes or unpushed commits exist):
   - `git fetch origin <baseBranch>`;
   - if the worktree has uncommitted or untracked changes, auto `git stash push -u -m "devflow-auto-pull <timestamp>"` to keep them (never blocks the pull);
   - if local unpushed commits exist, auto-create a backup branch `backup/auto-pull-<branch>-<timestamp>`;
   - then `git checkout -f -B <baseBranch> FETCH_HEAD` + `git reset --hard FETCH_HEAD`, aligning the worktree with the remote tip.
3. Use `config.detectStartDate` (fallback to today's local date when empty) and list all plan directories under `solutionDir` (supports `F####-.../US.../` and `US.../`).
4. Parse the date from the plan directory name (`US######-YYYYMMDD-...`; legacy `YYYY` year means `YYYY0101`); keep only plans with date `>= detection start date` (invalid names are skipped).
5. Read `<plan>/void.done`: if it contains a `status=success` line the plan is done and skipped.
6. Read the pipeline state (`GET /api/pipeline/state?id=<id>`): `pending` / `running` are skipped (no duplicate work). Every other incomplete item (including failed ones) is processed once the 60-second cooldown has elapsed. **Completion is determined only by `status=success` in `void.done`, not by failed/success state.**
7. For remaining plans call `POST /api/pipeline/run {id, us}` one by one (no `head` sent, no `.devflow-offset` written).
8. If the plan already has a previous agent session (from the previous job result `agentSessionId` or the job log directory's `<jobId>.session`), the server **does not add a new job to the task queue**: it resumes the original session with that `sessionId`, reads the unfinished workflow progress (`workflow-state.json` / logs), and sends the corresponding step prompt into the session to continue, updating state and `void.done` as usual. Only plans with no session yet get a new task.
9. First-time plans: the server creates a one-off task (copies `300_Code_Generation_Workflow` steps into `workflows_timer_subtask/<repoId>/<US>/<timestamp>_<hash>/` with a generated task prompt) and adds a `codegen` job to the task queue (serial per repo); resumed-session execution does not enter the task queue.

10. When a pipeline enables the Review comments & conflict monitor (`config.reviewMonitor`): call `POST /api/pipeline/review-scan {id}`; the server checks generated code for merge conflicts with the target branch, fetches review comments via `demo_plugins/reviewer`, and enqueues code-fix tasks (server-side cooldown prevents frequent remote calls).

The script is triggered every 15 seconds by `workflow-timer-sync` as a `type=shell, noAi` task; its output is not fed back to AI.
With `enqueue=false` (dry run) it only prints planned actions and does not call `/api/pipeline/run` (nor review-scan).
