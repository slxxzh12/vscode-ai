# Weekly async task stats (Friday 17:00)

Count the async tasks processed this week (since Monday 00:00) and output a one-sentence summary.

- Data: call local devflow `GET http://127.0.0.1:<port>/api/scheduler/jobs` (paginate/filter as needed; filter by createTime within this week), or refer to `/api/scheduler/summary`.
- Port: read `data/port.txt` under the app directory (or env `DEVFLOW_PORT`; dev is usually 33333).
- Stats: number of jobs processed this week (success / failed); output "Async tasks processed this week: N (success X / failed Y)".

Only compute stats and report; do not create, modify or delete any task.
