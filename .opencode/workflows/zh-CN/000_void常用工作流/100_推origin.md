推送 origin

请把当前分支代码推送到 origin 远端。

- 工作区有改动先按 docs/learn/git仓库提交检查和提交事项.md 检查并提交，只提交本次相关文件。
- 不要编译、构建或跑测试，检查完敏感信息后直接提交推送。
- 推送当前分支到 origin，不要强推。
- 凭据只从 env/ 读取，不要回显。
- 推送到 Gitee 的所有描述用中文；README.zh-CN.md 用中文。
- 中文提交信息必须用 UTF-8：先把提交信息写成 UTF-8（无 BOM）文件再执行 `git commit -F <文件>`，不要通过 PowerShell 命令行参数直接传中文（Windows PowerShell 5.1 可能按 GBK/ANSI 编码导致 Gitee 上乱码）；提交后可用 `git log -1 --pretty=%s` 确认。
- 完成后回显提交短哈希与结果。
