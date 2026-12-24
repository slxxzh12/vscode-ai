---
name: void_verify_client
description: Use when asked to verify/验证 or update the void-ai-server / void-ai-client green packages under D:\soft\void-ai-server and D:\soft\void-ai-client — stops running apps, deletes old void-ai* content, copies and extracts the latest dist-portable zip, renames it to void-ai-windows-x64, restores data, and starts apps. Triggers: 验证skill、验证客户端、更新客户端、停止所有应用、stop.bat.
---

# Verify Void Client（验证 / 更新 skill）

## 适用场景

- 需要把 `D:\root\devflow\devflow\dist-portable` 中最新绿色包同步到 `D:\soft\void-ai-server` 与 `D:\soft\void-ai-client` 并重新拉起时。
- 需要停止旧版本应用、清空旧目录、重新解压最新包时。

## 可执行步骤

直接运行脚本（在仓库根目录执行）：

```powershell
node .opencode\workflows\zh-CN\000_void常用工作流\void_verify_client\scripts\update-client.mjs
```

脚本 `scripts/update-client.mjs` 已实现完整流程：

1. 先备份两个目录里的 `data` 目录（根目录 `data` 或 `void-ai*` 目录内的 `data`）。
2. 对两个根目录下所有以 `void-ai` 开头的文件夹，找到并调用其中的 `stop.bat` 停止应用。
3. 删除两个根目录下所有以 `void-ai` 开头的文件/文件夹。
4. 把 `dist-portable` 中按修改时间最新的 release zip 复制到两个根目录。
5. 解压最新 zip，把解压出的 `void-ai-windows-x64-vYYYYMMDD_HHmmss` 重命名为 `void-ai-windows-x64`（去掉版本数字后缀）。
6. 把备份/根目录的 `data` 目录放进新解压的 `void-ai-windows-x64` 目录。
7. 拉起两个根目录下 `void-ai*` 目录里的 `start.bat`。

### 约束

- 常驻进程必须异步拉起，不能前台阻塞。
- 脚本默认路径：Client `D:\soft\void-ai-client`，Server `D:\soft\void-ai-server`，发布包 `D:\root\devflow\devflow\dist-portable`。
- 删除失败自动重试；仍失败需先排查进程/端口占用。
- 脚本输出会打印：备份、停止、删除、复制 zip、解压重命名、data 迁移、启动记录。

## 检查清单

- [ ] 已运行 `node .opencode\workflows\zh-CN\000_void常用工作流\void_verify_client\scripts\update-client.mjs`。
- [ ] 所有 `void-ai*` 旧目录的 `stop.bat` 已调用。
- [ ] 所有 `void-ai*` 旧文件/文件夹已删除。
- [ ] 最新 zip 已复制、解压并重命名为 `void-ai-windows-x64`（Client/Server 版本一致）。
- [ ] `data` 目录已放进新 `void-ai-windows-x64` 目录。
- [ ] Client 与 Server 的 `start.bat` 已异步拉起。
- [ ] 确认应用进程与端口状态符合预期。
