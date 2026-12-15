# Remaining tasks stats (daily at 08:00)

Call the local devflow scheduler summary API to get the current number of remaining tasks and output a one-sentence summary.

- API: `GET http://127.0.0.1:<port>/api/scheduler/summary`
- Port: read `data/port.txt` under the app directory (or env `DEVFLOW_PORT`; dev is usually 33333).
- Output: queued / pending / running / total; summarize in one sentence: "Remaining tasks: N (queued X / pending Y / running Z)".

Only compute stats and report; do not create, modify or delete any task.
