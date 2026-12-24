发布 Gitee

请把当前版本的 release 包推送到：

- Gitee：https://gitee.com/slxxzh12/vscode-ai/releases

版本取 dist-portable/ 下最新的 version.txt，只上传标准包 void-ai-windows-x64-<version>.zip（不上传 -opencode 包）。

发布时必须在 Release 说明（body）里写清本版本的主要改动简介，不要只写“标准包”：
- Gitee 的所有描述用**中文**（含 Release 说明）；README.zh-CN.md 用中文。
- 新建 Release 和更新已有 Release 时都要同步更新说明。

tag 已存在则复用；Release 已存在则更新附件。凭据只从 env/ 读取，不要回显或提交。

完成后回显 Release 链接、附件名与大小。
