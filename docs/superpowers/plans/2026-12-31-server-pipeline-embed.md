# Server 代码流水线内嵌 + JWT 授权 + 操作审计日志实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 成员端通过 iframe 内嵌 Server 自己的代码流水线网页（自动用入群 JWT 授权），并在页签标红显示 Server 流水线，同时 Server 对所有写操作记录审计日志并在流水线页面底部展示。

**Architecture:** Server 复用现有 `web/dist` SPA，新增 `/embed` 入口与基于 JWT + 群成员的请求鉴权（`X-DF-Token` 头 / WS `token` 参数）；前端在 iframe 内自动给同源 fetch/WS 附带令牌。成员端新增本机接口列出已入群 Server 及其流水线并换取 embed 地址/令牌，前端渲染红色 Server 页签与独立入口页，选中后直接内嵌 iframe。Server 在 HTTP 入口按请求级别统一记录写操作审计日志到 `<端口数据目录>/logs/audit.log`，页面底部只读展示。

**Tech Stack:** Node.js ESM + node:test、Vue 3 + TypeScript + Element Plus + Vitest、现有统一授权 JWT（`server/auth/store.js`）。

---

## 文件结构

**新增**
- `server/embed-auth.js`：内嵌请求的 JWT 解析、群成员校验、嵌入壳/静态资源路径判断。
- `server/audit-log.js`：审计日志追加写入与查询。
- `server/pipeline/remote-mount.js`：成员端本机接口 `/api/pipeline/remote/*`。
- `server/test/embed-auth.test.js`、`server/test/audit-log.test.js`、`server/test/remote-pipeline-mount.test.js`。
- `web/src/embed.ts`：嵌入模式初始化、postMessage 接收 token、全局 fetch/WS 注入。
- `web/src/embed.test.ts`、`web/src/components/PipelineTabs.test.ts`、`web/src/components/AuditLogPanel.vue`、`web/src/components/AuditLogPanel.test.ts`。

**修改**
- `server/index.js`：装配 embedAuth / auditLog / remotePipelineMount；门禁放行嵌入 JWT 与嵌入壳资源；WS 鉴权；审计中间件；`/api/audit/logs` 与 `/api/pipeline/remote/*` 路由。
- `web/src/main.ts`：嵌入模式等待授权后再挂载应用。
- `web/src/App.vue`：嵌入模式定位到「代码统计 → 文档仓」。
- `web/src/pipeline.ts`：新增 remote 接口封装。
- `web/src/components/PipelineTabs.vue`：Server 页签红色 + `IP:端口` 后缀，禁止改名/删除。
- `web/src/components/CodeStats.vue`：同步 Server 流水线、Server 页签内嵌 iframe、独立「服务器流水线」页签、底部审计日志面板。
- `shared/i18n/zh-CN.js`、`shared/i18n/en.js`：新增词条。

---

### Task 1: Server 内嵌鉴权模块 `server/embed-auth.js`

**Files:**
- Create: `server/embed-auth.js`
- Test: `server/test/embed-auth.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/embed-auth.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenFromReq, isEmbedMemberUser, isEmbedShellPath, createEmbedAuth } from '../embed-auth.js';

test('tokenFromReq 支持 X-DF-Token / Bearer / query token', () => {
  assert.equal(tokenFromReq({ headers: { 'x-df-token': ' a ' }, url: '/' }), 'a');
  assert.equal(tokenFromReq({ headers: { authorization: 'Bearer b' }, url: '/' }), 'b');
  assert.equal(tokenFromReq({ headers: {}, url: '/embed?token=c' }), 'c');
  assert.equal(tokenFromReq({ headers: {}, url: '/' }), '');
});

test('isEmbedMemberUser 仅匹配本 Server 群成员身份', () => {
  const groups = [{ hubId: 'me', members: [{ employeeId: 'E1', authEmployeeId: 'E1', username: 'alice' }] }];
  assert.equal(isEmbedMemberUser({ user: { employeeId: 'E1' }, groups, selfId: 'me' }), true);
  assert.equal(isEmbedMemberUser({ user: { username: 'alice' }, groups, selfId: 'me' }), true);
  assert.equal(isEmbedMemberUser({ user: { employeeId: 'E2' }, groups, selfId: 'me' }), false);
  assert.equal(isEmbedMemberUser({ user: { employeeId: 'E1' }, groups, selfId: 'other' }), false);
});

test('isEmbedShellPath 只放行 /embed 与静态资源', () => {
  assert.equal(isEmbedShellPath('/embed'), true);
  assert.equal(isEmbedShellPath('/assets/index-abc.js'), true);
  assert.equal(isEmbedShellPath('/favicon.svg'), true);
  assert.equal(isEmbedShellPath('/api/pipeline/pipelines'), false);
  assert.equal(isEmbedShellPath('/api/scheduler/jobs'), false);
  assert.equal(isEmbedShellPath('/other'), false);
});

test('createEmbedAuth 校验 Server 模式 + JWT + 群成员', () => {
  const groups = [{ hubId: 'me', members: [{ employeeId: 'E1' }] }];
  const resolve = createEmbedAuth({
    auth: { verify: (tk) => (tk === 'good' ? { id: 'u1', employeeId: 'E1', username: 'alice' } : null) },
    getGroups: () => groups,
    getSelfId: () => 'me',
    isServerModeOn: () => true,
  });
  assert.ok(resolve({ headers: { 'x-df-token': 'good' }, url: '/' }));
  assert.equal(resolve({ headers: { 'x-df-token': 'bad' }, url: '/' }), null);
  const off = createEmbedAuth({
    auth: { verify: () => ({ employeeId: 'E1' }) },
    getGroups: () => groups, getSelfId: () => 'me', isServerModeOn: () => false,
  });
  assert.equal(off({ headers: { 'x-df-token': 'good' }, url: '/' }), null);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/embed-auth.test.js"`
Expected: FAIL（`Cannot find module '../embed-auth.js'`）

- [ ] **Step 3: 实现模块**

```js
// server/embed-auth.js
export function tokenFromReq(req) {
  const h = (req && req.headers) || {};
  const x = String(h['x-df-token'] || '').trim();
  if (x) return x;
  const a = String(h.authorization || h.Authorization || '').trim();
  if (/^bearer\s+/i.test(a)) return a.replace(/^bearer\s+/i, '').trim();
  try {
    const u = new URL((req && req.url) || '/', 'http://localhost');
    return String(u.searchParams.get('token') || '').trim();
  } catch { return ''; }
}

export function isEmbedMemberUser({ user, groups, selfId } = {}) {
  if (!user) return false;
  const emp = String(user.employeeId || '').trim();
  const un = String(user.username || '').trim();
  const name = String(user.name || '').trim();
  if (!emp && !un && !name) return false;
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!g || !g.hubId || g.hubId !== selfId) continue;
    for (const m of Array.isArray(g.members) ? g.members : []) {
      if (!m) continue;
      const cands = [m.authEmployeeId, m.employeeId, m.authUsername, m.username, m.authName, m.name]
        .map((v) => String(v || '').trim()).filter(Boolean);
      if (!cands.length) continue;
      if (emp && cands.includes(emp)) return true;
      if (un && cands.includes(un)) return true;
      if (name && cands.includes(name)) return true;
    }
  }
  return false;
}

export function isEmbedShellPath(pathname) {
  const p = String(pathname || '');
  if (p === '/embed') return true;
  if (p.startsWith('/assets/')) return true;
  if (/^\/(favicon[^/]*|apple-touch-icon\.png|icon-\d+\.png|wechat\.png|robots\.txt|manifest\.webmanifest)$/.test(p)) return true;
  return false;
}

export function createEmbedAuth({ auth, getGroups = () => [], getSelfId = () => '', isServerModeOn = () => false } = {}) {
  return function resolve(req) {
    try {
      if (!isServerModeOn()) return null;
      const token = tokenFromReq(req);
      if (!token || !auth || typeof auth.verify !== 'function') return null;
      const user = auth.verify(token, { touch: false });
      if (!user) return null;
      if (!isEmbedMemberUser({ user, groups: getGroups(), selfId: getSelfId() })) return null;
      return { user, token };
    } catch { return null; }
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/embed-auth.test.js"`
Expected: PASS

- [ ] **Step 5: 提交（按仓库规则仅用户明确要求提交时执行）**

```powershell
git add server/embed-auth.js server/test/embed-auth.test.js
git commit -m "feat(embed): add embed JWT auth module"
```

---

### Task 2: 审计日志模块 `server/audit-log.js`

**Files:**
- Create: `server/audit-log.js`
- Test: `server/test/audit-log.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/audit-log.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuditLog } from '../audit-log.js';

test('record 追加写入，query 过滤/倒序/分页', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-audit-'));
  const file = path.join(dir, 'logs', 'audit.log');
  const audit = createAuditLog({ file });
  audit.record({ actor: { employeeId: 'E1', username: 'alice', via: 'embed' }, ip: '10.0.0.2', action: 'POST /api/pipeline/config', target: { type: 'api', id: '/api/pipeline/config', name: '' }, result: 'ok' });
  audit.record({ actor: { employeeId: 'E2', username: 'bob', via: 'local' }, ip: '127.0.0.1', action: 'POST /api/pipeline/upload-plan', target: { type: 'api', id: '/api/pipeline/upload-plan', name: 'US1' }, result: 'error', error: 'bad-us' });
  const all = audit.query({ pageSize: 10 });
  assert.equal(all.total, 2);
  assert.equal(all.logs[0].actor.employeeId, 'E2');
  const byActor = audit.query({ actor: 'alice' });
  assert.equal(byActor.total, 1);
  assert.equal(byActor.logs[0].actor.username, 'alice');
  const byAction = audit.query({ action: 'upload-plan' });
  assert.equal(byAction.total, 1);
  assert.equal(byAction.logs[0].result, 'error');
  const page2 = audit.query({ page: 2, pageSize: 1 });
  assert.equal(page2.logs.length, 1);
  assert.equal(page2.logs[0].actor.employeeId, 'E1');
});

test('文件不存在时 query 返回空列表且不抛错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-audit-empty-'));
  const audit = createAuditLog({ file: path.join(dir, 'audit.log'), logger: { warn() {} } });
  assert.deepEqual(audit.query(), { logs: [], total: 0, page: 1, pageSize: 20 });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/audit-log.test.js"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现模块**

```js
// server/audit-log.js
import fs from 'node:fs';
import path from 'node:path';

export function createAuditLog({ file, logger = console } = {}) {
  function record(entry = {}) {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), ...entry }) + '\n', 'utf8');
    } catch (e) {
      logger?.warn?.('audit write failed', (e && e.message) || e);
    }
  }
  function query({ actor = '', action = '', from = 0, to = 0, page = 1, pageSize = 20 } = {}) {
    let all = [];
    try {
      const raw = fs.readFileSync(file, 'utf8');
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { all.push(JSON.parse(line)); } catch { /* skip bad line */ }
      }
    } catch { all = []; }
    const af = String(actor || '').trim().toLowerCase();
    const xf = String(action || '').trim().toLowerCase();
    const f = Number(from) || 0;
    const tt = Number(to) || 0;
    const filtered = all.filter((e) => {
      const ts = Number(e && e.ts) || 0;
      if (f && ts < f) return false;
      if (tt && ts > tt) return false;
      if (xf && !String(e && e.action || '').toLowerCase().includes(xf)) return false;
      if (af) {
        const a = (e && e.actor) || {};
        const hay = [a.employeeId, a.username, a.name].map((v) => String(v || '').toLowerCase());
        if (!hay.some((v) => v.includes(af))) return false;
      }
      return true;
    }).reverse();
    const ps = Math.min(200, Math.max(1, Math.trunc(Number(pageSize) || 20)));
    const pg = Math.max(1, Math.trunc(Number(page) || 1));
    return { logs: filtered.slice((pg - 1) * ps, pg * ps), total: filtered.length, page: pg, pageSize: ps };
  }
  return { file, record, query };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/audit-log.test.js"`
Expected: PASS

- [ ] **Step 5: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add server/audit-log.js server/test/audit-log.test.js
git commit -m "feat(audit): add append-only audit log store"
```

---

### Task 3: 成员端 Server 流水线本机接口 `server/pipeline/remote-mount.js`

**Files:**
- Create: `server/pipeline/remote-mount.js`
- Test: `server/test/remote-pipeline-mount.test.js`

- [ ] **Step 1: 写失败测试**

```js
// server/test/remote-pipeline-mount.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemotePipelineMount } from '../pipeline/remote-mount.js';

function mkRes() {
  const out = { status: 0, body: null };
  return {
    out,
    writeHead(s) { out.status = s; },
    end(t) { try { out.body = JSON.parse(String(t || '{}')); } catch { out.body = t; } },
  };
}
function mkReq(method, url) { return { method, url, headers: {} }; }

function fakeEngine() {
  return {
    pub: { machineId: 'me' },
    store: {
      listGroups: () => [
        { id: 'g1', name: 'Srv1', serverName: 'Server-1', hubId: 'hub1', members: [{ machineId: 'hub1', host: '10.0.0.5', port: 22222 }, { machineId: 'me' }] },
        { id: 'own', name: 'Self', hubId: 'me', members: [{ machineId: 'me' }] },
      ],
      getHubToken: (id) => (id === 'g1' ? 'jwt-token' : ''),
    },
  };
}

test('remote mount：非本机 403；servers 拉取流水线并缓存；embed 返回地址与令牌', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return { ok: true, json: async () => ({ activeId: 'p1', pipelines: [{ id: 'p1', name: 'Repo1' }] }) };
  };
  const mount = createRemotePipelineMount({ engine: fakeEngine(), isLocal: (req) => req.local !== false, fetchFn });

  const denied = mkRes();
  await mount(mkReq('GET', '/api/pipeline/remote/servers'), denied, new URL('http://x/api/pipeline/remote/servers'));
  // 上例 local 缺省为 true；用 local:false 验证 403
  const reqDenied = { method: 'GET', url: '/api/pipeline/remote/servers', headers: {}, local: false };
  await mount(reqDenied, denied, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(denied.out.status, 403);

  const sres = mkRes();
  await mount(mkReq('GET', '/api/pipeline/remote/servers'), sres, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(sres.out.status, 200);
  assert.equal(sres.out.body.servers.length, 1);
  assert.deepEqual(sres.out.body.servers[0].pipelines, [{ id: 'p1', name: 'Repo1' }]);
  assert.equal(sres.out.body.servers[0].host, '10.0.0.5');
  assert.equal(calls[0].url, 'http://10.0.0.5:22222/api/pipeline/pipelines');
  assert.equal(calls[0].headers['X-DF-Token'], 'jwt-token');

  const eres = mkRes();
  await mount(mkReq('GET', '/api/pipeline/remote/embed?server=g1'), eres, new URL('http://x/api/pipeline/remote/embed?server=g1'));
  assert.equal(eres.out.status, 200);
  assert.equal(eres.out.body.url, 'http://10.0.0.5:22222/embed');
  assert.equal(eres.out.body.token, 'jwt-token');
});

test('remote mount：Server 不可达时返回 error 并保留上次列表', async () => {
  let fail = false;
  const fetchFn = async () => {
    if (fail) throw new Error('unreachable');
    return { ok: true, json: async () => ({ activeId: 'p1', pipelines: [{ id: 'p1', name: 'Repo1' }] }) };
  };
  const mount = createRemotePipelineMount({ engine: fakeEngine(), isLocal: () => true, fetchFn, cacheMs: 0 });
  const r1 = mkRes();
  await mount(mkReq('GET', '/'), r1, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(r1.out.body.servers[0].pipelines.length, 1);
  fail = true;
  const r2 = mkRes();
  await mount(mkReq('GET', '/'), r2, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(r2.out.status, 200);
  assert.equal(r2.out.body.servers[0].error, 'unreachable');
  assert.equal(r2.out.body.servers[0].pipelines.length, 1);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "server/test/remote-pipeline-mount.test.js"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现模块**

```js
// server/pipeline/remote-mount.js
export function createRemotePipelineMount({ engine, isLocal = () => true, logger = console, fetchFn = fetch, timeoutMs = 8000, cacheMs = 5000 } = {}) {
  let cache = { at: 0, data: null };

  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  function joinedServers() {
    const out = [];
    const selfId = engine && engine.pub ? engine.pub.machineId : '';
    const groups = (engine && engine.store && engine.store.listGroups) ? engine.store.listGroups() : [];
    for (const g of groups || []) {
      if (!g || !g.hubId || g.hubId === selfId) continue;
      const hub = (g.members || []).find((m) => m && m.machineId === g.hubId);
      const token = (engine.store.getHubToken && engine.store.getHubToken(g.id)) || '';
      const host = String((hub && hub.host) || '').trim();
      const port = Number(hub && hub.port) || 0;
      if (!host || !port || !token) continue;
      out.push({ id: g.id, name: String(g.serverName || g.name || `${host}:${port}`), host, port, token });
    }
    return out;
  }

  async function fetchPipelines(server) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetchFn(`http://${server.host}:${server.port}/api/pipeline/pipelines`, {
        headers: { 'X-DF-Token': server.token },
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`http-${res.status}`);
      const d = await res.json();
      const pipelines = (Array.isArray(d && d.pipelines) ? d.pipelines : [])
        .map((p) => ({ id: String((p && p.id) || ''), name: String((p && p.name) || (p && p.id) || '') }))
        .filter((p) => p.id);
      return { pipelines, activeId: String((d && d.activeId) || (pipelines[0] && pipelines[0].id) || '') };
    } finally { clearTimeout(timer); }
  }

  return async function mount(req, res, url) {
    try {
      if (!isLocal(req)) return sendJson(res, 403, { error: 'local-only' });
      const seg = url.pathname.replace(/^\/api\/pipeline\/remote/, '').split('/').filter(Boolean);
      if (req.method === 'GET' && seg[0] === 'servers') {
        const now = Date.now();
        if (cache.data && now - cache.at < cacheMs) return sendJson(res, 200, cache.data);
        const prevMap = new Map(((cache.data && cache.data.servers) || []).map((s) => [s.id, s]));
        const servers = [];
        for (const s of joinedServers()) {
          try {
            const r = await fetchPipelines(s);
            servers.push({ id: s.id, name: s.name, host: s.host, port: s.port, pipelines: r.pipelines, activeId: r.activeId });
          } catch (e) {
            servers.push({
              id: s.id, name: s.name, host: s.host, port: s.port,
              pipelines: (prevMap.get(s.id) && prevMap.get(s.id).pipelines) || [],
              error: String((e && e.message) || e),
            });
          }
        }
        const data = { servers };
        cache = { at: Date.now(), data };
        return sendJson(res, 200, data);
      }
      if (req.method === 'GET' && seg[0] === 'embed') {
        const id = String(url.searchParams.get('server') || '').trim();
        const s = joinedServers().find((x) => x.id === id);
        if (!s) return sendJson(res, 404, { error: 'not-joined' });
        return sendJson(res, 200, {
          url: `http://${s.host}:${s.port}/embed`,
          token: s.token,
          server: { id: s.id, name: s.name, host: s.host, port: s.port },
        });
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.warn?.('remote pipeline mount failed', (e && e.message) || e);
      return sendJson(res, 500, { error: 'internal' });
    }
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "server/test/remote-pipeline-mount.test.js"`
Expected: PASS

- [ ] **Step 5: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add server/pipeline/remote-mount.js server/test/remote-pipeline-mount.test.js
git commit -m "feat(pipeline): add member-side remote pipeline mount"
```

---

### Task 4: `server/index.js` 装配：嵌入鉴权、审计中间件、路由

**Files:**
- Modify: `server/index.js`（imports、`isEmbedShellPath` 使用、`embedAuthResolver`、`createWorkspace`、`initWorkspace`、请求门禁、WS 鉴权、路由分发）
- Test: `server/test/embed-auth.test.js`（Task 1 已覆盖纯逻辑；本任务用现有 `npm.cmd run test:server` 回归 + 手动冒烟说明）

- [ ] **Step 1: 增加 imports**

在 `server/index.js` 顶部 import 区追加：

```js
import { createEmbedAuth } from './embed-auth.js';
import { createAuditLog } from './audit-log.js';
import { createRemotePipelineMount } from './pipeline/remote-mount.js';
```

并在 `remoteAllowed` 附近新增全局解析器变量：

```js
let embedAuthResolver = null;
```

- [ ] **Step 2: 扩展 `remoteUserOf`**

把现有 `function remoteUserOf(req)` 改为先支持嵌入 JWT（保持本地返回 null）：

```js
function remoteUserOf(req) {
  if (isLocalReq(req)) return null;
  const embed = embedAuthResolver ? embedAuthResolver(req) : null;
  if (embed && embed.user) return { ...embed.user, via: 'embed' };
  const session = remoteSessionOf(req);
  if (!session?.userId) return null;
  try { return ws?.auth?.getUser(session.userId) || null; } catch { return null; }
}
```

- [ ] **Step 3: 扩展 WS 鉴权 `requireAuthWs`**

```js
const requireAuthWs = (req) => {
  if (isLocalReq(req)) return true;
  if (remoteAllowed(req)) return true;
  const embed = embedAuthResolver ? embedAuthResolver(req) : null;
  return !!embed;
};
```

- [ ] **Step 4: 在 `createWorkspace` 装配 embedAuth、auditLog、remotePipelineMount**

在 `createWorkspace` 中已有 `scheduler`/`pipelineMount` 区域之后，加入：

```js
const auditLog = createAuditLog({ file: path.join(paths.dir, 'logs', 'audit.log'), logger: log });
const embedAuth = createEmbedAuth({
  auth,
  getGroups: () => { try { return engine.store.listGroups(); } catch { return []; } },
  getSelfId: () => (engine.pub && engine.pub.machineId) || '',
  isServerModeOn: () => serverModeOn(),
});
const remotePipelineMount = createRemotePipelineMount({ engine, isLocal: isLocalReq, logger: log });

function resolveAuditActor(req) {
  if (isLocalReq(req)) {
    return {
      employeeId: String(engine.pub?.employeeId || identity.employeeId || identity.username || 'local'),
      username: String(engine.pub?.username || identity.username || ''),
      name: '',
      via: 'local',
    };
  }
  const u = remoteUserOf(req);
  if (u) {
    return {
      employeeId: String(u.employeeId || ''), username: String(u.username || ''), name: String(u.name || ''),
      via: u.via === 'embed' ? 'embed' : 'remote-web',
    };
  }
  return { employeeId: '', username: '', name: '', via: 'unknown' };
}

function requestAuditTarget(url) {
  const id = String(url.searchParams.get('id') || '').trim();
  const us = String(url.searchParams.get('us') || '').trim();
  return { type: 'api', id: url.pathname, name: us || id || '' };
}

function auditRequest(req, res, url) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  if (!(
    url.pathname.startsWith('/api/pipeline/')
    || url.pathname === '/api/doc-update'
    || url.pathname.startsWith('/api/scheduler/jobs')
    || url.pathname.startsWith('/api/scheduler/tasks')
    || url.pathname.startsWith('/api/scheduler/queue')
    || url.pathname.startsWith('/api/scheduler/cleanup')
  )) return;
  res.on('finish', () => {
    const status = Number(res.statusCode) || 0;
    auditLog.record({
      actor: resolveAuditActor(req),
      ip: clientIpOf(req),
      action: `${method} ${url.pathname}`,
      target: requestAuditTarget(url),
      result: status >= 400 ? 'error' : 'ok',
      status,
      ...(status >= 400 ? { error: `http-${status}` } : {}),
    });
  });
}
```

并在 `return { ... }` 上追加导出字段：`embedAuth, auditLog, remotePipelineMount`（同时保留原有所有字段）。

- [ ] **Step 5: 设置解析器并接入请求门禁 / 路由**

1. 在 `initWorkspace`（或 `ws = createWorkspace(...)` 之后的位置）设置：

```js
embedAuthResolver = ws.embedAuth && typeof ws.embedAuth.resolve === 'function' ? ws.embedAuth.resolve : null;
```

2. 修改 `server = http.createServer(async (req, res) => { ... })` 中非本机门禁块：

```js
  if (!isLocalReq(req)) {
    const peerReq = isPeerRequest(url.pathname, req.method);
    if (peerReq) {
      if (!serverModeOn()) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'server-mode-disabled' }));
        return;
      }
    } else {
      const embedHit = ws && ws.embedAuth && typeof ws.embedAuth.resolve === 'function' ? ws.embedAuth.resolve(req) : null;
      const shellAllowed = !embedHit && serverModeOn() && isEmbedShellPath(url.pathname);
      if (!embedHit && !shellAllowed) {
        // 既有远程访问门禁逻辑保持不变（remoteActive / remoteWebAllowedNow / 登录页 / Cookie）
        if (!remoteActive()) { /* 原样保留 */ }
        if (!remoteWebAllowedNow()) { /* 原样保留 */ }
        if (isDocumentReq(url, req.method)) { /* 原样保留 */ }
        else if (!remoteAllowed(req)) { /* 原样保留 */ }
      }
    }
  }
```

> 实施提示：把原有 `else { ... }` 整块缩进进 `if (!embedHit && !shellAllowed) { ... }`，不要改动其中任何现有逻辑；`isEmbedShellPath` 需在文件顶部 import：

```js
import { createEmbedAuth, isEmbedShellPath } from './embed-auth.js';
```

3. 在 `const url = new URL(req.url, 'http://localhost');` 之后、AI 站点拦截之前/之后调用审计注册（放在门禁之后最稳妥，避免未授权请求被记录成合法操作；建议放在 `if (!isLocalReq(req)) {...}` 整块之后）：

```js
  if (ws && ws.auditLog) {
    try { ws.auditLog.auditRequest ? ws.auditLog.auditRequest(req, res, url) : null; } catch { /* ignore */ }
  }
```

> 上面 `auditRequest` 定义在 `createWorkspace` 内。请在 `return { ... }` 中一并导出 `auditRequest`，并在此处调用：`ws.auditRequest(req, res, url)`。

4. 新增 `GET /api/audit/logs` 路由（放在 `/api/remote/heartbeat` 附近）：

```js
  if (url.pathname === '/api/audit/logs' && req.method === 'GET') {
    const q = {
      actor: url.searchParams.get('actor') || '',
      action: url.searchParams.get('action') || '',
      from: Number(url.searchParams.get('from') || 0) || 0,
      to: Number(url.searchParams.get('to') || 0) || 0,
      page: Number(url.searchParams.get('page') || 1) || 1,
      pageSize: Number(url.searchParams.get('pageSize') || 20) || 20,
    };
    const out = ws?.auditLog ? ws.auditLog.query(q) : { logs: [], total: 0, page: q.page, pageSize: q.pageSize };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out));
    return;
  }
```

5. 在 `/api/pipeline/` 分发前插入 remote 路由：

```js
  if (url.pathname.startsWith('/api/pipeline/remote/')) { await ws.remotePipelineMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/pipeline/')) { await ws.pipelineMount(req, res); return; }
```

- [ ] **Step 6: 运行服务端测试回归**

Run: `npm.cmd run test:server`
Expected: 全部既有测试 + Task 1~3 新测试通过

- [ ] **Step 7: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add server/index.js server/embed-auth.js
git commit -m "feat(server): wire embed auth, audit middleware and remote pipeline routes"
```

---

### Task 5: Web 嵌入模式初始化 `web/src/embed.ts` + `main.ts` + `App.vue`

**Files:**
- Create: `web/src/embed.ts`
- Modify: `web/src/main.ts`、`web/src/App.vue`
- Test: `web/src/embed.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
// web/src/embed.test.ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { withEmbedToken, embedTargetValue, embedTokenValue, resetEmbedStateForTest } from './embed';

describe('embed helpers', () => {
  it('withEmbedToken 为同源请求附加 X-DF-Token，跨域不附加', () => {
    const same = withEmbedToken('/api/pipeline/pipelines', undefined, 'tok1');
    const h1 = same.init?.headers as Headers;
    expect(h1.get('X-DF-Token')).toBe('tok1');
    const cross = withEmbedToken('http://other:22222/api/x', undefined, 'tok1');
    expect(cross.init).toBeUndefined();
  });

  it('嵌入授权消息仅接受来自 window.parent 且带 token 的消息', () => {
    resetEmbedStateForTest();
    expect(embedTokenValue()).toBe('');
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'df-embed-auth', token: 't1', target: { tab: 'docs', pipelineId: 'p1' } }, source: window }));
    expect(embedTokenValue()).toBe('');
    expect(embedTargetValue()).toBeNull();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm.cmd --prefix web -- run test src/embed.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `web/src/embed.ts`**

```ts
// web/src/embed.ts
export interface EmbedTarget { tab?: string; pipelineId?: string }
let embedToken = '';
let embedTarget: EmbedTarget | null = null;
let patched = false;

export function isEmbedMode(): boolean {
  try { return window.self !== window.top; } catch { return true; }
}

export function embedTokenValue(): string { return embedToken; }
export function embedTargetValue(): EmbedTarget | null { return embedTarget; }
export function resetEmbedStateForTest(): void { embedToken = ''; embedTarget = null; }

export function withEmbedToken(input: any, init: any, token: string): { input: any; init: any } {
  try {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const sameOrigin = new URL(url, location.href).origin === location.origin;
    if (!token || !sameOrigin) return { input, init };
    const nextInit = { ...(init || {}) };
    const headers = new Headers(nextInit.headers || (input && input.headers) || undefined);
    headers.set('X-DF-Token', token);
    nextInit.headers = headers;
    return { input, init: nextInit };
  } catch {
    return { input, init };
  }
}

export function installEmbedFetchPatch(): void {
  if (patched) return;
  patched = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = ((input: any, init?: any) => {
    const { input: i, init: ni } = withEmbedToken(input, init, embedToken);
    return origFetch(i, ni);
  }) as any;
  const OrigWS = window.WebSocket;
  const Wrapped: any = function (url: string | URL, protocols?: any) {
    let next = String(url || '');
    if (embedToken) {
      try {
        const u = new URL(next, location.href);
        if (u.origin === location.origin) { u.searchParams.set('token', embedToken); next = u.toString(); }
      } catch { /* ignore */ }
    }
    return protocols === undefined ? new OrigWS(next) : new OrigWS(next, protocols);
  };
  Wrapped.prototype = OrigWS.prototype;
  Wrapped.CONNECTING = 0; Wrapped.OPEN = 1; Wrapped.CLOSING = 2; Wrapped.CLOSED = 3;
  window.WebSocket = Wrapped as any;
}

export function initEmbedMode(timeoutMs = 10000): Promise<{ token: string; target: EmbedTarget | null } | null> {
  if (!isEmbedMode()) return Promise.resolve(null);
  installEmbedFetchPatch();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    window.addEventListener('message', (ev) => {
      if (ev.source !== window.parent) return;
      const d: any = ev.data || {};
      if (d.type !== 'df-embed-auth' || !d.token) return;
      window.clearTimeout(timer);
      embedToken = String(d.token);
      embedTarget = d.target && typeof d.target === 'object' ? d.target : null;
      resolve({ token: embedToken, target: embedTarget });
    });
  });
}
```

- [ ] **Step 4: 修改 `web/src/main.ts`**

把挂载包成 `mountApp()`，嵌入模式先等待授权：

```ts
import { createApp } from 'vue';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';
import App from './App.vue';
import './styles.css';
import { t } from './i18n';
import { applyLegacyEdgeClass } from './legacyEdge';
import { initEmbedMode, isEmbedMode } from './embed';

applyLegacyEdgeClass();

try {
  const u = new URL(location.href);
  if (u.searchParams.has('__df')) {
    u.searchParams.delete('__df');
    history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
  }
} catch { /* ignore */ }

function mountApp() {
  const app = createApp(App);
  app.config.globalProperties.$t = t;
  app.use(ElementPlus);
  app.mount('#app');
}

if (isEmbedMode()) {
  void initEmbedMode().then(() => { mountApp(); });
} else {
  mountApp();
}
```

- [ ] **Step 5: 修改 `web/src/App.vue` 嵌入模式定位**

在 `web/src/App.vue` `<script setup>` 中导入：

```ts
import { isEmbedMode, embedTargetValue } from './embed';
```

在 `onMounted(async () => {` 开头加入：

```ts
  if (isEmbedMode()) {
    rail.value = 'stat';
    statTab.value = 'docs';
  }
```

> 说明：`rail`、`statTab` 为 App.vue 已存在的 ref；`embedTargetValue().pipelineId` 由 CodeStats 读取（Task 6）。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm.cmd --prefix web -- run test src/embed.test.ts`
Expected: PASS

- [ ] **Step 7: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add web/src/embed.ts web/src/embed.test.ts web/src/main.ts web/src/App.vue
git commit -m "feat(web): add iframe embed mode with JWT postMessage auth"
```

---

### Task 6: 成员端 remote API 封装与 Pipeline 页签组件

**Files:**
- Modify: `web/src/pipeline.ts`
- Modify: `web/src/components/PipelineTabs.vue`
- Test: `web/src/components/PipelineTabs.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
// web/src/components/PipelineTabs.test.ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import PipelineTabs from './PipelineTabs.vue';

describe('PipelineTabs remote tabs', () => {
  it('Server 页签红色并带 IP:端口，不显示删除按钮且双击不改名', async () => {
    const w = mountC(PipelineTabs, {
      props: {
        pipelines: [
          { id: 'default', name: '本地仓' },
          { id: 'remote:g1:p1', name: '远端仓', remote: { serverId: 'g1', host: '10.0.0.5', port: 22222 } },
        ],
        activeId: 'default',
      },
    });
    await flushPromises();
    const tabs = w.findAll('.ptab');
    const remote = tabs.find((t) => t.classes().includes('remote'));
    expect(remote).toBeTruthy();
    expect(remote!.text()).toContain('远端仓');
    expect(remote!.text()).toContain('10.0.0.5:22222');
    expect(remote!.find('.ptab-x').exists()).toBe(false);
    const local = tabs.find((t) => !t.classes().includes('remote'));
    expect(local!.find('.ptab-x').exists()).toBe(true);
  });

  it('点击 Server 页签 emit switch', async () => {
    const w = mountC(PipelineTabs, {
      props: { pipelines: [{ id: 'remote:g1:p1', name: 'R', remote: { serverId: 'g1', host: 'h', port: 1 } }], activeId: '' },
    });
    await w.find('.ptab-name').trigger('click');
    expect(w.emitted('switch')?.[0]).toEqual(['remote:g1:p1']);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm.cmd --prefix web -- run test src/components/PipelineTabs.test.ts`
Expected: FAIL（`.remote` 不存在、`ptab-x` 仍渲染）

- [ ] **Step 3: 修改 `web/src/components/PipelineTabs.vue`**

props 类型与模板改为：

```ts
defineProps<{
  pipelines: { id: string; name: string; solutionDir?: string; remote?: { serverId: string; host: string; port: number } }[];
  activeId: string;
}>();
```

模板：

```html
  <div class="pipeline-tabs">
    <div v-for="p in pipelines" :key="p.id" class="ptab" :class="{ on: p.id === activeId, hasx: pipelines.length > 1, remote: !!p.remote }">
      <input v-if="editingId === p.id && !p.remote" :ref="bindRenameInput" v-model="editingName" class="ptab-edit"
        @click.stop @keydown.enter.prevent="commitRename(p)" @keydown.esc.prevent="cancelRename" @blur="commitRename(p)" />
      <button v-else type="button" class="ptab-name" :title="(p.remote ? p.name : $t('pipeline.tab_rename')) + (p.solutionDir ? ' · ' + p.solutionDir : '')"
        @click="emit('switch', p.id)" @dblclick.stop="!p.remote && startRename(p)">
        {{ p.name }}<span v-if="p.remote" class="ptab-srv">{{ p.remote.host }}:{{ p.remote.port }}</span>
      </button>
      <button v-if="pipelines.length > 1 && !p.remote" type="button" class="ptab-x" :title="$t('pipeline.tab_remove')" @click="emit('remove', p.id)">×</button>
    </div>
    <button type="button" class="ptab padd" :title="$t('pipeline.tab_add')" @click="emit('add')">＋</button>
  </div>
```

样式追加：

```css
.ptab.remote { border-color: #d33; color: #e5484d; }
.ptab.remote.on { background: #d33; border-color: #d33; color: #fff; }
.ptab.remote:hover { border-color: #d33; }
.ptab-srv { margin-left: 6px; font-size: 11px; opacity: .85; }
```

- [ ] **Step 4: 在 `web/src/pipeline.ts` 追加 remote API**

```ts
export interface RemoteServerInfo {
  id: string; name: string; host: string; port: number;
  pipelines: { id: string; name: string }[]; activeId?: string; error?: string;
}
export function listRemoteServers(): Promise<{ servers: RemoteServerInfo[] }> {
  return api('GET', '/api/pipeline/remote/servers');
}
export function getRemoteEmbed(serverId: string): Promise<{ url: string; token: string; server?: { id: string; name: string; host: string; port: number } }> {
  return api('GET', `/api/pipeline/remote/embed?server=${encodeURIComponent(serverId)}`);
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm.cmd --prefix web -- run test src/components/PipelineTabs.test.ts`
Expected: PASS

- [ ] **Step 6: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add web/src/pipeline.ts web/src/components/PipelineTabs.vue web/src/components/PipelineTabs.test.ts
git commit -m "feat(pipeline): red remote server tabs with host:port"
```

---

### Task 7: 审计日志面板组件 `AuditLogPanel.vue`

**Files:**
- Create: `web/src/components/AuditLogPanel.vue`
- Test: `web/src/components/AuditLogPanel.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
// web/src/components/AuditLogPanel.test.ts
// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import AuditLogPanel from './AuditLogPanel.vue';

function ok(payload: unknown) { return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }; }

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('AuditLogPanel', () => {
  it('拉取 /api/audit/logs 并展示操作人、动作与结果', async () => {
    const fn = vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/audit/logs')) return ok({
        logs: [
          { ts: 1700000000000, actor: { employeeId: 'E1', username: 'alice', via: 'embed' }, ip: '10.0.0.2', action: 'POST /api/pipeline/config', target: { type: 'api', id: '/api/pipeline/config', name: '' }, result: 'ok' },
          { ts: 1700000001000, actor: { employeeId: 'E2', username: 'bob', via: 'local' }, ip: '127.0.0.1', action: 'POST /api/pipeline/upload-plan', target: { type: 'api', id: '/api/pipeline/upload-plan', name: 'US1' }, result: 'error', error: 'bad-us' },
        ],
        total: 2, page: 1, pageSize: 20,
      });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(AuditLogPanel, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const text = w.text();
    expect(text).toContain('alice');
    expect(text).toContain('POST /api/pipeline/config');
    expect(text).toContain('10.0.0.2');
    w.unmount();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm.cmd --prefix web -- run test src/components/AuditLogPanel.test.ts`
Expected: FAIL（组件不存在）

- [ ] **Step 3: 实现组件**

```vue
<!-- web/src/components/AuditLogPanel.vue -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../i18n';

interface AuditEntry {
  ts: number; actor?: { employeeId?: string; username?: string; name?: string; via?: string };
  ip?: string; action?: string; target?: { type?: string; id?: string; name?: string };
  result?: string; error?: string; status?: number;
}

const logs = ref<AuditEntry[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const actor = ref('');
const action = ref('');
const loading = ref(false);
const error = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

function fmtTime(ms: number): string {
  if (!ms) return '-';
  try { return new Date(ms).toLocaleString(); } catch { return '-'; }
}
function actorText(a: AuditEntry['actor']): string {
  if (!a) return '-';
  const id = String(a.employeeId || a.username || a.name || '').trim();
  const via = a.via ? t(`audit.via.${a.via}`) : '';
  return via ? `${id || '-'} (${via})` : (id || '-');
}
async function load() {
  loading.value = true;
  try {
    const q = new URLSearchParams();
    q.set('page', String(page.value));
    q.set('pageSize', String(pageSize.value));
    if (actor.value.trim()) q.set('actor', actor.value.trim());
    if (action.value.trim()) q.set('action', action.value.trim());
    const res = await fetch(`/api/audit/logs?${q.toString()}`);
    if (!res.ok) throw new Error(`http-${res.status}`);
    const d = await res.json();
    logs.value = Array.isArray(d?.logs) ? d.logs : [];
    total.value = Number(d?.total) || 0;
    error.value = '';
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
}
function search() { page.value = 1; void load(); }
function onPage(p: number) { page.value = p; void load(); }
function onSize(s: number) { pageSize.value = s; page.value = 1; void load(); }

onMounted(() => { void load(); timer = setInterval(() => { void load(); }, 5000); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <div class="auditpanel" :aria-label="$t('audit.title')">
    <div class="audit-head">
      <span class="audit-title">{{ $t('audit.title') }}</span>
      <input v-model="actor" class="audit-input" :placeholder="$t('audit.filter.actor')" @keydown.enter="search" />
      <input v-model="action" class="audit-input" :placeholder="$t('audit.filter.action')" @keydown.enter="search" />
      <button type="button" class="audit-btn" @click="search">{{ $t('common.search') }}</button>
      <button type="button" class="audit-btn" @click="load">{{ $t('audit.refresh') }}</button>
    </div>
    <div v-if="error" class="audit-err">{{ error }}</div>
    <el-table :data="logs" size="small" border :empty-text="$t('audit.empty')" v-loading="loading">
      <el-table-column :label="$t('audit.col.time')" width="170">
        <template #default="{ row }">{{ fmtTime(row.ts) }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.actor')" min-width="150">
        <template #default="{ row }">{{ actorText(row.actor) }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.ip')" width="120">
        <template #default="{ row }">{{ row.ip || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.action')" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">{{ row.action || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.target')" min-width="160" show-overflow-tooltip>
        <template #default="{ row }">{{ row.target?.name || row.target?.id || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.result')" width="110">
        <template #default="{ row }">
          <span :class="row.result === 'ok' ? 'audit-ok' : 'audit-bad'">
            {{ row.result === 'ok' ? $t('audit.ok') : $t('audit.error') }}
          </span>
          <span v-if="row.error" class="audit-errtext"> · {{ row.error }}</span>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      small background layout="total, sizes, prev, pager, next"
      :total="total" :current-page="page" :page-size="pageSize" :page-sizes="[20, 50, 100]"
      @current-change="onPage" @size-change="onSize"
    />
  </div>
</template>

<style scoped>
.auditpanel { margin-top: 14px; padding: 10px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); }
.audit-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
.audit-title { font-size: 13px; font-weight: 600; color: var(--tx1); margin-right: 6px; }
.audit-input { background: var(--bg1); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; font: inherit; font-size: 12px; width: 150px; }
.audit-btn { background: var(--bg4); color: var(--ac2); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 8px; font-size: 12px; cursor: pointer; }
.audit-ok { color: var(--ok, #3fb950); }
.audit-bad { color: var(--err); }
.audit-err { color: var(--err); font-size: 12px; margin-bottom: 6px; }
.audit-errtext { color: var(--tx4); font-size: 11px; }
</style>
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm.cmd --prefix web -- run test src/components/AuditLogPanel.test.ts`
Expected: PASS

- [ ] **Step 5: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add web/src/components/AuditLogPanel.vue web/src/components/AuditLogPanel.test.ts
git commit -m "feat(audit): add read-only audit log panel"
```

---

### Task 8: CodeStats 集成（同步 Server 流水线、iframe、独立入口、审计面板）

**Files:**
- Modify: `web/src/components/CodeStats.vue`
- Test: `web/src/components/CodeStats.docs.test.ts`（追加用例）

- [ ] **Step 1: 追加失败测试**

在 `web/src/components/CodeStats.docs.test.ts` 末尾追加 describe：

```ts
describe('CodeStats Server 流水线内嵌', () => {
  it('同步 Server 流水线为红色页签（带 IP:端口），选中后渲染 iframe，本地页签仍可见', async () => {
    const fn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/remote/servers')) return ok({
        servers: [{ id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222, pipelines: [{ id: 'p1', name: '远端仓' }] }],
      });
      if (u.startsWith('/api/pipeline/remote/embed')) return ok({ url: 'http://10.0.0.5:22222/embed', token: 'tok', server: { id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222 } });
      if (u.startsWith('/api/audit/logs')) return ok({ logs: [], total: 0, page: 1, pageSize: 20 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '本地仓', solutionDir: 'D:/sol', codeDir: 'D:/code' }] });
      if (u.startsWith('/api/pipeline/state')) return ok({ solutionDir: 'D:/sol', revs: {}, baseline: [], items: {} });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs' } });
    await flushPromises(); await flushPromises();
    const tabs = w.findAll('.ptab');
    const remote = tabs.find((t) => t.classes().includes('remote'));
    expect(remote).toBeTruthy();
    expect(remote!.text()).toContain('10.0.0.5:22222');
    await remote!.find('.ptab-name').trigger('click');
    await flushPromises(); await flushPromises();
    expect(w.find('iframe.remote-embed-frame').exists()).toBe(true);
    expect(w.find('.docgrid').exists()).toBe(false);
    w.unmount();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm.cmd --prefix web -- run test src/components/CodeStats.docs.test.ts`
Expected: FAIL（未渲染红色远程页签 / 无 iframe）

- [ ] **Step 3: 修改 `web/src/components/CodeStats.vue` 的 script**

1. import 补充：

```ts
import { listRemoteServers, getRemoteEmbed, type RemoteServerInfo } from '../pipeline';
import AuditLogPanel from './AuditLogPanel.vue';
import { embedTargetValue, isEmbedMode } from '../embed';
```

2. `StatTab` 类型与 tabs：

```ts
type StatTab = 'code' | 'docs' | 'docstats' | 'scheduler' | 'channels' | 'server';
```

把原 `const leftTabs: StatTab[] = ['docs', 'scheduler', 'channels'];` 替换为：

```ts
const remoteServers = ref<RemoteServerInfo[]>([]);
const remoteTabs = ref<{ id: string; name: string; remote: { serverId: string; host: string; port: number }; pipelineId: string }[]>([]);
const activeRemoteTabId = ref('');
const leftTabs = computed<StatTab[]>(() => {
  const base: StatTab[] = ['docs', 'scheduler', 'channels'];
  if (remoteServers.value.length) base.push('server');
  return base;
});
const allPipelines = computed(() => [
  ...pipelines.value.map((p) => ({ ...p })),
  ...remoteTabs.value.map((r) => ({ id: r.id, name: r.name, remote: r.remote })),
]);
const activeTabId = computed(() => activeRemoteTabId.value || activePipelineId.value);
const activeRemoteTab = computed(() => remoteTabs.value.find((r) => r.id === activeRemoteTabId.value) || null);
```

3. 远程同步与嵌入逻辑（放在 `loadPipelines` 附近）：

```ts
const embedState = ref<{ url: string; token: string; pipelineId: string } | null>(null);
const embedError = ref('');
const embedFrame = ref<HTMLIFrameElement | null>(null);
let remoteTimer: ReturnType<typeof setInterval> | undefined;

async function loadRemoteServers() {
  try {
    const r = await listRemoteServers();
    const servers = Array.isArray(r?.servers) ? r.servers : [];
    remoteServers.value = servers;
    const nextTabs: typeof remoteTabs.value = [];
    for (const s of servers) {
      for (const p of (s.pipelines || [])) {
        nextTabs.push({
          id: `remote:${s.id}:${p.id}`, name: p.name,
          remote: { serverId: s.id, host: s.host, port: s.port }, pipelineId: p.id,
        });
      }
    }
    remoteTabs.value = nextTabs;
    if (activeRemoteTabId.value && !nextTabs.some((t) => t.id === activeRemoteTabId.value)) {
      activeRemoteTabId.value = '';
    }
    if (activeRemoteTab.value) void loadEmbedFor(activeRemoteTab.value);
  } catch { /* 保留上次同步结果 */ }
}

async function loadEmbedFor(tab: { id: string; name: string; remote: { serverId: string; host: string; port: number }; pipelineId: string }) {
  embedError.value = '';
  embedState.value = null;
  try {
    const r = await getRemoteEmbed(tab.remote.serverId);
    if (!r?.url || !r?.token) throw new Error('embed-unavailable');
    embedState.value = { url: r.url, token: r.token, pipelineId: tab.pipelineId };
  } catch (e: any) {
    embedError.value = t('pipeline.remote_embed.failed', { msg: String(e?.message || e) });
  }
}

function onEmbedFrameLoad() {
  if (!embedState.value || !embedFrame.value?.contentWindow) return;
  let origin = '';
  try { origin = new URL(embedState.value.url).origin; } catch { return; }
  embedFrame.value.contentWindow.postMessage(
    { type: 'df-embed-auth', token: embedState.value.token, target: { tab: 'docs', pipelineId: embedState.value.pipelineId } },
    origin,
  );
}

function onPipelineTabSwitch(id: string) {
  if (String(id).startsWith('remote:')) {
    const tab = remoteTabs.value.find((r) => r.id === id);
    if (!tab) return;
    activeRemoteTabId.value = id;
    void loadEmbedFor(tab);
    return;
  }
  activeRemoteTabId.value = '';
  embedState.value = null;
  embedError.value = '';
  void switchPipeline(id);
}

const standaloneServerId = ref('');
const standaloneEmbed = ref<{ url: string; token: string } | null>(null);
const standaloneError = ref('');
const standaloneFrame = ref<HTMLIFrameElement | null>(null);
async function loadStandaloneEmbed() {
  standaloneError.value = '';
  standaloneEmbed.value = null;
  const id = standaloneServerId.value;
  if (!id) return;
  try {
    const r = await getRemoteEmbed(id);
    if (!r?.url || !r?.token) throw new Error('embed-unavailable');
    standaloneEmbed.value = { url: r.url, token: r.token };
  } catch (e: any) {
    standaloneError.value = t('pipeline.remote_embed.failed', { msg: String(e?.message || e) });
  }
}
function onStandaloneFrameLoad() {
  if (!standaloneEmbed.value || !standaloneFrame.value?.contentWindow) return;
  let origin = '';
  try { origin = new URL(standaloneEmbed.value.url).origin; } catch { return; }
  standaloneFrame.value.contentWindow.postMessage({ type: 'df-embed-auth', token: standaloneEmbed.value.token, target: { tab: 'docs' } }, origin);
}
watch([remoteServers, standaloneServerId], () => {
  if (!standaloneServerId.value && remoteServers.value.length) standaloneServerId.value = remoteServers.value[0].id;
  void loadStandaloneEmbed();
});
```

4. 在 CodeStats 的 `onMounted` 中启动同步（现有 1277 行附近）：

```ts
  void loadRemoteServers();
  remoteTimer = setInterval(() => { void loadRemoteServers(); }, 10000);
```

并在 `onBeforeUnmount` 清理：

```ts
  if (remoteTimer) clearInterval(remoteTimer);
```

5. 在 `loadPipelines` 后处理嵌入目标：

在 `loadPipelines()` 成功赋值 `activePipelineId` 后追加：

```ts
    if (isEmbedMode()) {
      const target = embedTargetValue();
      if (target?.pipelineId && pipelines.value.some((p) => p.id === target.pipelineId)) {
        activePipelineId.value = target.pipelineId;
      }
    }
```

- [ ] **Step 4: 修改 `CodeStats.vue` template**

1. `PipelineTabs` 使用合并列表与切换函数：

```html
        <PipelineTabs
          :pipelines="allPipelines"
          :active-id="activeTabId"
          @switch="onPipelineTabSwitch"
          @add="addPipeline"
          @remove="removePipelineById"
          @rename="renamePipeline"
        />
```

2. docs 页签模板结构调整：把 `PipelineTabs` 提到 docs section 顶部、`docgrid` 区域包在 `v-if="!activeRemoteTab"`，并增加远程 iframe 与审计面板：

```html
    <section v-else-if="tab === 'docs'" class="pane scroll">
      <PipelineTabs
        :pipelines="allPipelines"
        :active-id="activeTabId"
        @switch="onPipelineTabSwitch"
        @add="addPipeline"
        @remove="removePipelineById"
        @rename="renamePipeline"
      />
      <div v-if="activeRemoteTab" class="remote-embed-wrap">
        <div v-if="embedError" class="docerr">{{ embedError }}</div>
        <iframe
          v-else-if="embedState"
          ref="embedFrame"
          class="remote-embed-frame"
          :src="embedState.url"
          :title="activeRemoteTab.name"
          referrerpolicy="no-referrer"
          allow="clipboard-read; clipboard-write"
          @load="onEmbedFrameLoad"
        />
      </div>
      <template v-else>
        <div class="docgrid">
          <!-- 原有 docmain / docaside 内容原样保留，但移除其中原来的 PipelineTabs 节点（已移到上方） -->
        </div>
        <AuditLogPanel />
      </template>
    </section>
```

3. 新增独立入口 section（放在 scheduler 之前）：

```html
    <section v-else-if="tab === 'server'" class="pane server-embed-pane">
      <div class="server-embed-bar">
        <label class="docchk"><span>{{ $t('pipeline.remote_embed.select_server') }}</span></label>
        <select v-model="standaloneServerId" class="docinput docselect">
          <option v-for="s in remoteServers" :key="s.id" :value="s.id">{{ s.name }} · {{ s.host }}:{{ s.port }}</option>
        </select>
        <button type="button" class="pick" @click="loadStandaloneEmbed">{{ $t('audit.refresh') }}</button>
      </div>
      <div v-if="standaloneError" class="docerr">{{ standaloneError }}</div>
      <iframe
        v-else-if="standaloneEmbed"
        ref="standaloneFrame"
        class="remote-embed-frame standalone"
        :src="standaloneEmbed.url"
        title="server-pipeline"
        referrerpolicy="no-referrer"
        allow="clipboard-read; clipboard-write"
        @load="onStandaloneFrameLoad"
      />
    </section>
```

4. 样式追加到 scoped style：

```css
.remote-embed-wrap { margin-top: 8px; }
.remote-embed-frame { width: 100%; height: calc(100vh - 140px); min-height: 520px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg1); }
.remote-embed-frame.standalone { height: calc(100vh - 190px); }
.server-embed-pane { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; }
.server-embed-bar { display: flex; align-items: center; gap: 8px; }
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm.cmd --prefix web -- run test src/components/CodeStats.docs.test.ts`
Expected: PASS（含新用例，原有 docs 用例也通过；AuditLogPanel 的 fetch 被 mock 返回空列表）

- [ ] **Step 6: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add web/src/components/CodeStats.vue web/src/components/CodeStats.docs.test.ts
git commit -m "feat(pipeline): embed server pipeline page with red tabs and standalone entry"
```

---

### Task 9: i18n 词条与最终回归

**Files:**
- Modify: `shared/i18n/zh-CN.js`、`shared/i18n/en.js`

- [ ] **Step 1: 追加中英词条（两文件键集合保持一致）**

zh-CN.js 追加（放在 `codestat.tab.*` 附近与 `pipeline.plan_upload.*` 附近均可）：

```js
  'codestat.tab.server': '服务器流水线',
  'pipeline.remote_embed.failed': '无法打开服务器流水线页面：{msg}',
  'pipeline.remote_embed.select_server': '选择服务器',
  'audit.title': '操作审计日志',
  'audit.filter.actor': '按操作人筛选',
  'audit.filter.action': '按动作筛选',
  'audit.refresh': '刷新',
  'audit.empty': '暂无审计记录',
  'audit.col.time': '时间',
  'audit.col.actor': '操作人',
  'audit.col.ip': '来源 IP',
  'audit.col.action': '动作',
  'audit.col.target': '对象',
  'audit.col.result': '结果',
  'audit.ok': '成功',
  'audit.error': '失败',
  'audit.via.local': '本机',
  'audit.via.embed': '内嵌',
  'audit.via.remote-web': '远程网页',
  'audit.via.unknown': '未知',
```

en.js 追加：

```js
  'codestat.tab.server': 'Server Pipeline',
  'pipeline.remote_embed.failed': 'Failed to open server pipeline page: {msg}',
  'pipeline.remote_embed.select_server': 'Select server',
  'audit.title': 'Operation Audit Log',
  'audit.filter.actor': 'Filter by actor',
  'audit.filter.action': 'Filter by action',
  'audit.refresh': 'Refresh',
  'audit.empty': 'No audit records',
  'audit.col.time': 'Time',
  'audit.col.actor': 'Actor',
  'audit.col.ip': 'Source IP',
  'audit.col.action': 'Action',
  'audit.col.target': 'Target',
  'audit.col.result': 'Result',
  'audit.ok': 'Success',
  'audit.error': 'Failed',
  'audit.via.local': 'Local',
  'audit.via.embed': 'Embed',
  'audit.via.remote-web': 'Remote web',
  'audit.via.unknown': 'Unknown',
```

> `common.search` 若已存在则直接复用；不存在则在两文件同时补 `'common.search': '搜索' / 'Search'`。

- [ ] **Step 2: 运行 i18n 检查**

Run: `npm.cmd run check:i18n`
Expected: 通过（无缺失/不对称词条）

- [ ] **Step 3: 运行类型检查与全部测试**

Run:
```powershell
npm.cmd run typecheck
npm.cmd run test:server
npm.cmd --prefix web -- run test
```
Expected: 全部通过

- [ ] **Step 4: 手动冒烟**

1. 启动 Server 端与成员端（按 AGENTS 规范用 `node scripts/dev-bg.js` 或两个终端 `npm.cmd run dev:server` / `npm.cmd run dev:web`）。
2. 在 Server 开启 Server 模式，生成邀请链接给成员端加入。
3. 成员端进入「代码统计 → 文档仓」：应看到红色 Server 流水线页签（带 `IP:端口`），点击后主体显示 Server 流水线页面且无需登录页。
4. 在嵌入页内上传方案并开始生成；Server 端任务队列应出现作业。
5. 在流水线页面底部「操作审计日志」看到操作记录（操作人显示成员工号/用户名与 `(内嵌)`、来源 IP、动作、对象、结果）；Server 本机操作同样记录并显示 `(本机)`。
6. 切回本地流水线页签可正常编辑本地配置；独立「服务器流水线」页签可整页内嵌并切换 Server。

- [ ] **Step 5: 提交（按仓库规则仅在用户明确要求提交时执行）**

```powershell
git add shared/i18n/zh-CN.js shared/i18n/en.js
git commit -m "feat(i18n): add embed pipeline and audit log strings"
```

---

## 自查记录

- **Spec 覆盖**：内嵌 `/embed` + JWT 群成员鉴权（Task 1/4/5）；红色 Server 页签+`IP:端口`+本地并存（Task 6/8）；独立入口页（Task 8）；postMessage 自动授权与 fetch/WS 注入（Task 5）；成员端本机 remote 接口（Task 3/6）；审计日志记录所有写操作（含本机/管理员/成员）与底部展示（Task 2/4/7/8）；i18n 与测试（Task 9）。
- **占位符**：无 TBD/TODO。
- **类型/命名一致**：`createEmbedAuth`/`isEmbedShellPath`/`tokenFromReq`/`isEmbedMemberUser`、`createAuditLog`、`createRemotePipelineMount`、`listRemoteServers`/`getRemoteEmbed`/`RemoteServerInfo`、`withEmbedToken`/`initEmbedMode`/`embedTargetValue` 在相关任务中一致引用。
