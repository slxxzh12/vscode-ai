---
name: gitee_developer
description: Gitee 代码交付：编码后自验证、提交并推送分支、发起合并请求（MR），不直推默认分支。
mode: primary
---

# Gitee 代码交付

在完成代码修改后，按顺序执行「自验证 → 提交 → 推送分支 → 发起合并」：

## 1. 自验证
- 运行本仓库的测试与构建（如 `npm.cmd test`、`npm.cmd run build:web`，以 AGENTS.md / README 为准）。
- 失败先修复再重跑；不得带着失败进入提交。

## 2. 提交
- 先看 `git status`，只提交本次相关文件；不要 `git add -A` 一把梭。
- 按 `docs/learn/git仓库提交检查和提交事项.md` 做敏感信息扫描；`env/` 不得入库。
- 提交信息用中文 Conventional Commits（`type(scope): 描述`）。

## 3. 推送与发起合并
- 推送到当前工作分支，不直推默认分支、不强推。
- 通过远端 API 发起合并请求（Gitee 即 MR/PR）。令牌等凭据只从 `env/`（如 `env/gitee-release.ini`）读取，禁止写死或回显。
- 是否自动合并由流水线配置决定；未开启时只发起 MR，等待人工审核。

## 约束
- 其他内部仓库/提交目标同理：远端地址、分支、凭据一律从 `env/` 或配置读取，不在代码或文档里写死。
