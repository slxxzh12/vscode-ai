---
name: void_verify_client
description: Use when asked to verify/验证 or update the void-ai-client / void-ai-server green packages under D:\soft\void-ai-client and D:\soft\void-ai-server — stops running apps, cleans old version dirs, copies the latest dist-portable package into both dirs, migrates client data, and starts them. Triggers: 验证skill、验证客户端、更新客户端、停止所有应用、stop.bat.
---

# Verify Void Client（验证 / 更新 skill）

## 适用场景

- 需要把 `dist-portable` 中最新的绿色包同步到 `D:\soft\void-ai-server` 与 `D:\soft\void-ai-client` 并重新拉起时。
- 需要先停止旧版本应用、清掉旧版本目录再验证最新包时。

## 输入（脚本默认值）

- Client 根目录：`D:\soft\void-ai-client`
- Server 根目录：`D:\soft\void-ai-server`
- 发布包目录：`D:\root\devflow\devflow\dist-portable`
- 版本目录：带数字结尾的版本文件夹，如 `void-ai-windows-x64-v20261224_162407`

## 可执行步骤

直接运行脚本（在仓库根目录执行）：

```powershell
node .opencode\skills\void_verify_client\scripts\update-client.mjs
```

脚本 `scripts/update-client.mjs` 已实现完整流程，顺序如下：

1. 遍历 Client / Server 根目录下所有以数字结尾的版本目录，调用各自 `stop.bat` 停止应用。
2. 删除实际调用过 `stop.bat` 的旧版本目录。
3. 在 `dist-portable` 中按修改时间取最新 `void-ai-windows-x64-vYYYYMMDD_HHmmss.zip`。
4. 对 Client / Server 根目录：先清空该根目录下所有带数字的版本目录（包括同名旧内容），再解压最新 zip；并确保只保留最新版本目录，其余数字结尾旧版本目录全部删除（只保留最新 2026 版本目录）；无数字后缀的旧目录 `void-ai-windows-x64` 保留用于数据迁移。
5. 把 `D:\soft\void-ai-client\void-ai-windows-x64` 内的子文件夹（如 `data\`、环境配置等）合并复制到新解压版本目录。
6. 用 `Start-Process` 异步拉起 Client 与 Server 最新版本目录下的 `start.bat`。

### 约束

- 常驻进程必须异步拉起，不能前台阻塞。
- 只删除带数字后缀的版本目录，不动 `void-ai-windows-x64` 旧目录，不删除其他 `.zip` 之外的资料。
- 删除失败会自动重试；仍失败需先排查进程占用/端口占用。
- 脚本输出中会打印：停止的目录、删除/清理目录、最新 zip 与版本目录、迁移的文件夹、启动结果。

## 输出

- 停止、清理、删除、保留的目录清单。
- 最新 zip 名称与解压后的版本目录（Client / Server 版本一致）。
- 迁移的文件夹清单。
- Client / Server 的 `start.bat` 启动记录。

## 检查清单

- [ ] 已运行 `node .opencode\skills\void_verify_client\scripts\update-client.mjs`。
- [ ] 所有旧版本目录的 `stop.bat` 已调用并删除。
- [ ] 最新 zip 已解压到 Client 与 Server（版本号一致）。
- [ ] 两个根目录下仅保留最新 2026 版本目录，其他数字后缀旧版本目录已删除。
- [ ] 已将 `void-ai-windows-x64` 内文件夹迁移到新解压目录。
- [ ] 已异步拉起 Client 与 Server 最新版本目录的 `start.bat`。
- [ ] 确认应用进程与端口状态符合预期。
