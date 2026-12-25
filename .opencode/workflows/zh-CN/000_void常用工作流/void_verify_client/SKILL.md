---
name: void_verify_client
description: 'Use when asked to verify/验证 or update the void-ai-server / void-ai-client green packages under D:\soft\void-agents\server\void-ai-server and D:\soft\void-agents\server\void-ai-client — stops running void-ai* apps, deletes old content, copies and extracts the latest dist-portable zip, renames it to void-ai-windows-x64 (no version suffix), overlays config from D:\soft\void-agents\config\<name>\void-ai-windows-x64, and starts both apps asynchronously. Triggers: 验证skill、验证客户端、更新客户端、停止所有应用.'
---

# Verify Void Client（验证 / 更新 skill）

## 适用场景

- 需要把 `D:\root\devflow\devflow\dist-portable` 中最新绿色包同步到 `D:\soft\void-agents\server\void-ai-server` 与 `D:\soft\void-agents\server\void-ai-client` 并重新拉起时。
- 需要停止旧版本应用、清空旧目录、重新解压最新包、用 `D:\soft\void-agents\config` 里的配置覆盖新包时。

## 可执行步骤

直接运行脚本（在仓库根目录执行）：

```powershell
node .opencode\workflows\zh-CN\000_void常用工作流\void_verify_client\scripts\update-client.mjs
```

脚本 `scripts/update-client.mjs` 已实现完整流程：

1. 用 JS 扫描并 `taskkill` 仅两个目标根目录下运行中的 `void-ai*` 实例（不动其他目录实例/端口）。
2. 删除两个根目录下所有以 `void-ai` 开头的文件/文件夹。
3. 把 `dist-portable` 中按修改时间最新且已写完的 release zip 复制到两个根目录。
4. 用 JS 调 `tar.exe` 解压最新 zip（比 PowerShell 快），把解压出的 `void-ai-windows-x64-vYYYYMMDD_HHmmss` 重命名为 `void-ai-windows-x64`（去掉版本数字后缀）。
5. 用 JS 将 `D:\soft\void-agents\config\<rootName>\void-ai-windows-x64` 下的内容递归覆盖新包 `void-ai-windows-x64`（同名文件以 config 为准，不保留旧包 `data`）。
6. 删除复制到根目录的 zip。
7. 用 JS 异步 `spawn` `wscript //nologo script\start-hidden.vbs` 拉起两个新包（等价 `start.bat`）。

### 约束

- 常驻进程必须异步拉起，不能前台阻塞。
- 脚本默认路径：Server `D:\soft\void-agents\server\void-ai-server`，Client `D:\soft\void-agents\server\void-ai-client`，配置 `D:\soft\void-agents\config`，发布包 `D:\root\devflow\devflow\dist-portable`。
- 目标包目录固定为 `void-ai-windows-x64`（无版本号后缀）。
- 删除失败自动重试；仍失败需先排查进程/端口占用。
- 全流程（停止、删除、解压、重命名、config 覆盖、启动）都在 `scripts/update-client.mjs` 内用 JS 完成，不再逐个调用 `stop.bat`/`start.bat`。
- 脚本输出会打印：停止、删除、复制 zip、解压重命名、config 覆盖、启动记录。

## 检查清单

- [ ] 已运行 `node .opencode\workflows\zh-CN\000_void常用工作流\void_verify_client\scripts\update-client.mjs`。
- [ ] 两个目标根目录下运行中的 `void-ai*` 实例已被 JS 停止（其他目录实例保留）。
- [ ] 所有 `void-ai*` 旧文件/文件夹已删除。
- [ ] 最新 zip 已复制、解压并重命名为 `void-ai-windows-x64`（Client/Server 版本一致）。
- [ ] `config\<rootName>\void-ai-windows-x64` 已递归覆盖到新包。
- [ ] 复制到根目录的 zip 已删除。
- [ ] Client 与 Server 已通过 JS `spawn` `wscript` 异步拉起。
- [ ] 确认应用进程与端口状态符合预期。
