# 000 · Development Workflow Parameter Configuration

> This file is read by the 15-second check script `100_Check_and_enqueue_tasks.js` in the same folder.
> Only `key: value` lines are recognized (`#` lines are comments; other markdown content is ignored).
> Changes take effect on the next scan (within 15 seconds) without restart; delete or leave empty to use all defaults.

## Parameters

- port — service port. Leave empty to use the startup argument `--port` / environment variable `DEVFLOW_PORT` / `data/port.txt`.
- pull — whether to force-sync the docs repo to the latest `origin/<baseBranch>` before scanning (default true): local uncommitted/untracked changes are auto-stashed, unpushed commits are auto-backed up to a backup branch, then force-aligned to the remote; local state never blocks pulling.
- enqueue — whether to actually enqueue codegen tasks; false means only detect and print the plan without enqueueing (dry run, default true).

## Current configuration

```conf
# Port (empty = auto)
port:

# Pull docs repo before scanning
pull: true

# Enqueue (false = detect only)
enqueue: true
```

## Task cleanup (automatic queue cleanup, no configuration needed)

- S-level (second-level schedules, such as this folder's 15s scan): cleaned up **1 hour** after enqueue once finished.
- Minute-level tasks: cleaned up **1 day** after enqueue once finished.
- Hour-level / normal tasks: cleaned up **30 days** after enqueue once finished.
- Day-level and above (daily/weekly/monthly, `Every:Nd`): cleaned up **90 days** after enqueue once finished.
- The task queue scans **once every hour** and removes completed tasks that have reached their cleanup time, avoiding too much history affecting scheduling.
