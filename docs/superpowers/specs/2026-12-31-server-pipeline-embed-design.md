# Server 代码流水线内嵌与 JWT 授权 + 操作审计日志设计

日期：2026-12-31
状态：待评审

## 1. 背景与目标

成员端（用户侧）通过 Server 邀请码加入 Master/Server 后，希望直接使用 Server 侧的代码生成流水线能力，而不需要在成员端重复实现一套只读同步 UI。

目标：

1. 成员端通过 iframe 直接内嵌 Server 自己的网页版代码流水线页面，页面内操作与 Server 本机一致（上传方案、生成代码、查看任务队列、修改配置、增删流水线等）。
2. 打开内嵌页面时自动使用入群时保存的统一授权 JWT 完成授权，不需要手动输入 Token。
3. 成员端流水线页签自动同步 Server 的流水线列表：Server 流水线页签用红色标识，名称后展示 `IP:端口`；本地流水线照常存在、可编辑，两者并存可切换。选中 Server 页签时主体区域内嵌 Server 页面。
4. 另提供独立的「服务器代码生成流水线」入口页面，整页内嵌 Server 的代码流水线页面；多 Server 时可切换；该页签默认不出现，仅在 Agent 集群中添加/接入了其他 Server 时显示。
5. Server 端对流水线相关写操作统一记录审计日志（操作人、来源 IP、时间、动作、对象、结果），成员与 Server 本机/管理员的操作都记录，并在流水线页面底部展示，可按条件查看。

非目标：

- 不为成员端定制一套只读流水线表单、不复制上传/队列逻辑（内嵌 Server 原生页面）。
- 不改变本地流水线（未入群/本地页签）的既有行为。
- 不改变现有 Server 远程访问（限时授权、手动登录页）机制，内嵌授权是独立通道。

## 2. 总体方案

```
成员端浏览器
  ├─ 本地流水线页签（本地 API，可编辑）
  ├─ Server 流水线红色页签 / 独立入口页
  │     └─ <iframe src="http://<serverHost>:<serverPort>/embed">
  │            ├─ postMessage 接收入群 JWT（仅内存）
  │            └─ 嵌入模式全局 fetch / WebSocket 自动携带 X-DF-Token
  └─ 成员端本机后端
        ├─ GET /api/pipeline/remote/servers   （读取已入群 Server + 用 JWT 拉流水线列表）
        └─ GET /api/pipeline/remote/embed       （仅本机：返回 Server embed 地址 + 令牌）

Server（Master）
  ├─ /embed 页面（复用现有 web/dist，无需新 UI）
  ├─ 非本机门禁扩展：Server 模式开启 + 有效统一 JWT + 属于本 Server 群成员 → 放行
  ├─ 原有 /api/pipeline/*、/api/scheduler/*、/api/doc-update 等（能力同本机）
  └─ 审计日志：pipeline / doc-update / scheduler 写操作统一记录，页面底部只读展示
```

## 3. Server 侧设计

### 3.1 嵌入入口与静态资源

- 新增文档路由 `/embed`：返回现有 `web/dist/index.html`（与 SPA 入口一致）。该文档请求不经过远程登录页/远程访问开关门禁。
- 静态资源 `/assets/*`、`/favicon*` 等纯静态文件对内嵌页面放行（仅静态产物，不含数据）。
- 其他非本机请求仍走既有门禁逻辑（远程访问开关、手动登录页），不放松。

### 3.2 嵌入模式鉴权（新增 `server/embed-auth.js`）

- 请求携带统一授权 JWT：请求头 `X-DF-Token: <jwt>` 或 `Authorization: Bearer <jwt>`；WebSocket 握手通过查询参数 `?token=<jwt>` 传递（仅握手用，不写日志）。
- 校验条件（全部满足才放行非本机请求）：
  1. `serverModeOn()` 为真；
  2. JWT 通过 `ws.auth.verify` 校验且未过期；
  3. JWT 对应用户身份（employeeId/username）属于本 Server 群成员（`engine.store.listGroups()` 中本机为 hub 的群，成员 `authEmployeeId` / `employeeId` / `authUsername` / `username` 任一匹配）；
  4. 请求目标为可远程使用的 Server 能力（内嵌页面使用到的 API/WS 均放行，与本机等价）。
- 不满足时：API 返回 403 JSON（`not-member` / `bad-token` / `server-mode-disabled`），WS 拒绝连接。
- `remoteUserOf(req)` 扩展：对嵌入 JWT 请求解析出 `{ id, employeeId, username, name, via: 'embed' }`，用于任务创建归属、操作人展示与审计。
- 鉴权失败不打印 JWT 明文；日志只记录用户标识与失败原因。

### 3.3 嵌入模式前端初始化（web）

- 新增 `web/src/embed.ts`，在 `main.ts` 最早期判断嵌入模式（`window.self !== window.top` 或服务端注入标记）。
- 等待父窗口 `postMessage({ type: 'df-embed-auth', token, target? })`：
  - 校验 `event.source === window.parent`；token 只存内存，不写 localStorage/URL/日志。
  - 收到 token 后再挂载 Vue 应用；超时（如 10s）未收到则展示等待授权的提示。
  - 父窗口与自身同源（本机流水线页签用 iframe 加载本机 `/embed`）时无需 token，直接沿用本机身份挂载。
- 全局请求拦截：
  - 包装 `window.fetch`：对同源请求自动附加 `X-DF-Token`；
  - 包装 `WebSocket`：握手 URL 附加 `token` 查询参数。
- 收到 `target` 时导航到对应页面：默认「代码统计 → 文档仓（代码生成流水线）」；支持指定 Server 流水线 id（用于红色页签定位）。

### 3.4 审计日志（新增 `server/audit-log.js`）

- 存储：追加写入 `<端口数据目录>/logs/audit.log`（JSON Lines，UTF-8），字段：
  - `ts`（毫秒时间戳）
  - `actor`：`{ employeeId, username, name, via }`，`via` 为 `local`（Server 本机）/ `embed`（内嵌 JWT 成员）/ `remote-web`（远程网页会话）
  - `ip`：来源 IP（本机为回环/主机标识）
  - `action`：动作标识（如 `pipeline.upload-plan`、`pipeline.config`、`pipeline.pipelines.remove`、`scheduler.job.retry`）
  - `target`：`{ type, id, name }`
  - `method`、`path`
  - `result`：`ok` | `error`；`error`：失败原因（不含敏感信息）
- 记录范围：流水线页面可触发的所有写操作：
  - `/api/pipeline/*` 的非 GET 请求（上传方案、提交方案、启动任务、配置保存、流水线增删改、切换活动流水线、初始化、文档分析/审计/写入、自验证、监控开关、重试、扫描、运行等）
  - `POST /api/doc-update`
  - `/api/scheduler/jobs/*`、`/api/scheduler/tasks*` 的新增/修改/删除/审批/拒绝/取消/重试/停止/清理/优先级/继续等写操作
- 记录时机：在对应 mount 的处理入口解析操作人/对象/动作，处理结束后按响应状态码写入结果；异步写入不阻塞响应，失败只告警不返回给调用方。
- 查询接口：`GET /api/audit/logs?actor=&action=&from=&to=&page=&pageSize=`
  - 返回 `{ logs, total, page, pageSize }`；`pageSize` 上限 200；默认按时间倒序。
  - 访问权限与流水线页面一致：本机、远程网页会话、有效嵌入 JWT 成员均可查询；不提供修改/删除日志接口。
- 新增单文件模块 `server/audit-log.js` 负责追加写入与查询，在 `server/index.js` 装配，传入与 `operatorOf` 同源的 actor 解析器与 `clientIpOf`。

### 3.5 成员端本机接口（新增 `server/pipeline/remote-mount.js`）

仅本机可调用（沿用 `isLocal` 判断）：

- `GET /api/pipeline/remote/servers`
  - 读取本机已加入的 Server（`hubId !== 本机` 且保存了 hub 地址与邀请 JWT 的群）。
  - 对本机后端直接调用 `http://<host>:<port>/api/pipeline/pipelines`（请求头 `X-DF-Token: <jwt>`）获取 Server 流水线与数量；短缓存（如 5 秒）避免频繁请求。
  - 返回：`{ servers: [{ id, host, port, name, pipelines: [{ id, name }], error? }] }`；不可达时返回 `error` 并保留上次成功缓存的流水线列表。
  - 不向日志输出 JWT。
- `GET /api/pipeline/remote/embed?server=<serverId>`
  - 返回 `{ url: 'http://<host>:<port>/embed', token: '<入群 JWT>' }`，供本机前端创建 iframe 后 postMessage 传 token；仅本机可调。

## 4. 成员端前端设计

### 4.1 流水线页签（`PipelineTabs.vue` + `CodeStats.vue`）

- 启动/进入文档仓页签时调用 `GET /api/pipeline/remote/servers` 并在页面活跃期间定时刷新（如 10 秒）实现自动同步。
- 页签结构：`本地流水线 + 各 Server 的流水线`。
  - Server 页签样式为红色（新增 `.ptab.remote` 红色边框/文字/底色提示），标题显示 `name · <host>:<port>`；不显示本地的新增/删除/改名控件对 Server 页签的编辑（点击该页签只切换展示）。
  - 多 Server 时各自页签都带对应 `IP:端口`。
- 选中 Server 页签：
  - 主体区域不再渲染本地文档仓表单，改为 iframe（`src` 为该 Server 的 `/embed`），加载完成后 `postMessage({ type: 'df-embed-auth', token, target: { pipelineId } })`；iframe 加 `allow="clipboard-read; clipboard-write"` 等必要权限，`referrerpolicy="no-referrer"`。
  - iframe 不可达时显示错误占位与重试按钮。
- 选中本地页签：同样以 iframe 展示本机独立页 `/embed`（同源免 token），不再内联渲染流水线主体；本机与 client 机器嵌入的是同一个独立页面，页面内嵌对应代码生成流水线内容；切换页签不污染本地流水线状态。

### 4.2 独立入口「服务器代码生成流水线」

- 在「代码统计」顶部页签增加「服务器代码生成流水线」页签，默认不出现；仅当 Agent 集群中添加了其他 Server（存在已加入的外部 Server）时才显示。
- 入群多个 Server 时顶部提供 Server 选择（显示名称与 `IP:端口`）；主体整页内嵌该 Server 的 `/embed` 页面，授权流程同上。
- 未加入任何 Server 时不显示该入口。

### 4.3 嵌入式页面内审计日志展示

- 新增 `web/src/components/AuditLogPanel.vue`（`el-table` + `el-pagination`，列表只读，支持按操作人/动作/时间筛选刷新）。
- 放置在「代码统计 → 文档仓」页签左侧流水线配置列（文档仓设置）的最底部，不占用右侧上传/任务栏空间（本地流水线页面与内嵌 Server 页面都会显示各自 Server 的审计日志）；默认显示最近 20 条，支持翻页与手动刷新。
- 列：时间、操作人（工号/用户名 + 来源 `local/embed/remote-web`）、来源 IP、动作、对象、结果（成功/失败及原因）。
- 中英文词条同步补齐。

## 5. 安全与边界

- 内嵌通道只接受有效统一 JWT 且身份属于本 Server 群成员；Server 模式关闭、JWT 无效/过期、非群成员一律拒绝，不降级为匿名访问。
- JWT 仅通过 `postMessage`/内存传递与请求头携带；不走 URL query、不写日志、不落盘到浏览器存储。
- 静态资源放行仅限前端构建产物，不包含任何 API 数据。
- 成员在内嵌页面拥有与 Server 本机页面相同的写权限（已确认），所有写操作都会记录审计日志，可追溯到 JWT 对应用户。
- 审计日志只追加不提供删除接口；查询结果不回显令牌类字段。
- 成员端 `/api/pipeline/remote/*` 仅本机访问，避免局域网他人借成员端获取入群 JWT。

## 6. 错误处理

- Server 不可达/超时：流水线页签保留上次成功同步的列表，页签上/iframe 内展示错误提示与重试；定时同步继续自动重试。
- 嵌入授权失败（403/超时）：iframe 内展示授权失败原因（非群成员/登录已失效/Server 未开启等），不展示原始令牌。
- 审计写入失败：仅记录服务端告警日志，不影响主流程返回值。
- 上传/提交/生成等页面内操作失败：沿用 Server 现有页面提示逻辑。

## 7. 测试

- Server 单元测试：
  - 嵌入 JWT 鉴权：有效群成员放行、非群成员 403、无效/过期 JWT 403、Server 模式关闭 403；
  - `/embed` 与静态资源放行，其他远程请求仍按原门禁；
  - `remoteUserOf` 对嵌入请求解析出用户；
  - 审计日志：写操作产生记录（含 actor/ip/action/target/result）、失败结果也记录、查询接口筛选/分页、非本机无权限访问成员端 remote 接口。
  - 成员端 `GET /api/pipeline/remote/servers`：正常拉取、Server 不可达返回错误与缓存、embed 接口只本机可调。
- 前端单元测试：
  - 红色 Server 页签渲染与 `IP:端口` 后缀、与本地页签共存；
  - 选中 Server 页签渲染 iframe 并 postMessage 授权、本地页签恢复可编辑；
  - 独立入口页仅入群后显示、多 Server 切换；
  - 嵌入模式 fetch/WS 自动附加 token、收到错误来源消息忽略；
  - AuditLogPanel 列表/筛选/分页渲染。
- 回归：本地流水线配置、上传、任务队列既有测试全部通过；`npm.cmd test`、`npm.cmd run typecheck`、`npm.cmd run check:i18n`。

## 8. 涉及文件（预估）

- 新增：`server/embed-auth.js`、`server/audit-log.js`、`server/pipeline/remote-mount.js`、`web/src/embed.ts`、`web/src/components/AuditLogPanel.vue`、对应单测。
- 修改：`server/index.js`（门禁装配、`/embed` 路由、remoteUserOf、审计上下文）、`server/workflow-pipeline/mount.js`、`server/scheduler/jobs-mount.js`、`server/http-api.js`（`/api/audit/logs`、`/api/doc-update` 审计）、`shared/i18n/zh-CN.js`、`shared/i18n/en.js`、`web/src/main.ts`、`web/src/pipeline.ts`、`web/src/components/CodeStats.vue`、`web/src/components/PipelineTabs.vue`。
