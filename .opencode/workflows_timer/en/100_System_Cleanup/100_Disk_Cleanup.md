# Disk cleanup

Please analyze the disk space that can be cleaned on this Windows machine, give cleanup recommendations, and perform cleanup after I confirm.

Confirm context first (run commands, do not guess):
- Current user home: `$env:USERPROFILE`
- System drive: `$env:SystemDrive`
- User temp: `$env:TEMP`; Windows temp: `C:\Windows\Temp`

Focus on (check only what exists, list largest first):
- `.local` and `.local\share` under the user home (especially `.local\share`, which piles up temp files and caches; list path, size, last modified first; do not touch config files, credentials, or files in use)
- User temp and Windows temp directories
- Windows Update cache `C:\Windows\SoftwareDistribution\Download` (stop `wuauserv` before cleanup, restore it after)
- Browser caches and dev tool caches (npm/pip/cargo/gradle/go, etc.)
- Dell SupportAssist cache/logs (`C:\ProgramData\Dell\...`, prefer its built-in cleanup when possible)
- Thunder cache `C:\ProgramData\Thunder Network\XLLiveUD` (delete only after confirming it is not download data)
- Recycle Bin and old Agent history data

Requirements:
1. Scan and summarize cleanup candidates: path, size, last modified time, and risk level (safe/caution/risky).
2. List items recommended for cleanup and items not to delete (config, credentials, files in use, etc.).
3. Do not delete anything yet; wait for my confirmation on which items to clean, then delete and report freed space and failures.
4. Prefer moving to the Recycle Bin unless I explicitly ask for permanent deletion.
