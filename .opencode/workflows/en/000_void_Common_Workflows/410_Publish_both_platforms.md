Publish Gitee+GitHub

Push the current version's release package to:

- Gitee: https://gitee.com/slxxzh12/vscode-ai/releases
- GitHub: https://github.com/slxxzh12/vscode-ai/releases

Take the version from the latest version.txt under dist-portable/; upload only the standard package void-ai-windows-x64-<version>.zip (do not upload the -opencode package).

The Release body must describe this version's main changes; do not just write "standard package":
- All Gitee descriptions must be in **Chinese** (including the Release notes); README.zh-CN.md in Chinese.
- All GitHub descriptions must be in **English** (including the Release notes); README.md in English.
- Both creating and updating a Release must update the description.
- Echo both Chinese and English summaries when done.

Chinese encoding requirements (to avoid garbled Chinese on Gitee; mandatory):
- All Chinese content such as the Gitee Release body must be read/written as UTF-8 (no BOM): prefer a Node script using `fs.writeFileSync(path, text, 'utf8')` to write a text file, then `fs.readFileSync(path, 'utf8')` and `JSON.stringify` to send it. Do not pass Chinese via PowerShell 5.1 `Out-File` / `Set-Content` (defaults to ANSI/UTF-16), redirection, or inline `-d "中文..."` arguments.
- Gitee API JSON request bodies must explicitly set `Content-Type: application/json; charset=utf-8`; if writing files from PowerShell, use `[System.IO.File]::WriteAllText(path, text, [System.Text.UTF8Encoding]::new($false))`.
- After publishing, re-read the Gitee Release details to confirm the Chinese description renders correctly; if it is still garbled, fix the encoding and update the Release body again.

Reuse the tag if it exists; update the asset if the Release exists. Read credentials only from env/; never echo or commit them.

When done, echo both Release links, asset name, and size.
