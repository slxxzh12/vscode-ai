发布 Gitee

请把当前版本的 release 包推送到：

- Gitee：https://gitee.com/slxxzh12/vscode-ai/releases

版本取 dist-portable/ 下最新的 version.txt，只上传标准包 void-ai-windows-x64-<version>.zip（不上传 -opencode 包）。

发布时必须在 Release 说明（body）里写清本版本的主要改动简介，不要只写“标准包”：
- Gitee 的所有描述用**中文**（含 Release 说明）；README.zh-CN.md 用中文。
- 新建 Release 和更新已有 Release 时都要同步更新说明。

中文编码要求（避免 Gitee 中文乱码，必须遵守）：
- Release 说明等所有中文内容必须按 UTF-8（无 BOM）读写：优先用 Node 脚本 `fs.writeFileSync(path, text, 'utf8')` 写入文本文件，再用 `fs.readFileSync(path, 'utf8')` 读回后通过 `JSON.stringify` 发送；不要在 PowerShell 5.1 里用 `Out-File` / `Set-Content`（默认 ANSI/UTF-16）、重定向或 `-d "中文..."` 内联参数传中文。
- 调用 Gitee API 的 JSON 请求体必须显式设置 `Content-Type: application/json; charset=utf-8`；如用 PowerShell 写文件，必须用 `[System.IO.File]::WriteAllText(path, text, [System.Text.UTF8Encoding]::new($false))`。
- 发布完成后重新读取 Gitee Release 详情，确认中文说明正常显示；若仍是乱码，修正编码后重新更新 Release 说明。

tag 已存在则复用；Release 已存在则更新附件。凭据只从 env/ 读取，不要回显或提交。

完成后回显 Release 链接、附件名与大小。
