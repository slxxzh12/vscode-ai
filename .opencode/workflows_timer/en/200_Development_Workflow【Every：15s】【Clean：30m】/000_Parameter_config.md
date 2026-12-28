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

## Task cleanup (max retention)

- Folder names may include a cleanup marker, such as this folder's 【Clean：30m】: the max retention is 30 minutes (the save/cleanup time is visible in the folder name and configurable when creating a directory task).
- Without 【Clean：…】 the default follows the schedule granularity: second-level **30 minutes**, minute-level **1 day**, hour-level **30 days**, day-level and above **90 days**.
- Each queue job records its max retention and expiry cleanup time on enqueue; only finished (success/failed) jobs past expiry are deleted.
- The task queue scans **every 30 minutes** and removes finished jobs that have reached their cleanup time, avoiding too much history affecting scheduling.
