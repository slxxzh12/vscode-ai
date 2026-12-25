// LLM 中转站默认代理转换插件。
// 本文件会被直接加载执行；修改后在中转站面板点「重载插件」即生效，无需重启服务。
// 核心 server/llm-proxy.js 负责鉴权、缓存、选上游与转发；所有协议/上游差异都在这里转换。
//
// ============================== ctx 字段 ==============================
// 请求阶段（onRequest / onUpstream）：
// - ctx.providerId       当前上游 id（onRequest 里可改成其它已配置 provider 实现路由）
// - ctx.method           请求方法（GET / POST ...）
// - ctx.path             路径（/api/llm/<pid> 之后的部分，如 /v1/chat/completions）
// - ctx.query            查询串（不含 ?）
// - ctx.headers          发往上游的请求头对象（可直接增删改）
// - ctx.body             请求体 Buffer；JSON 可用 ctx.setJson(obj) 同步更新 json 与 body
// - ctx.json             请求体解析后的 JSON（非 JSON 为 undefined）
// - ctx.provider         { id, name, baseURL, hasKey }（不含上游明文 key）
// - ctx.user             当前授权用户信息（auth 校验结果）
// - onUpstream 额外提供：
//   - ctx.upstreamKey    本次轮询选中的上游 API Key（未配置时为空字符串）
//   - ctx.target         当前完整上游 URL 字符串；改它可重定向到任意地址（改完按新 URL 请求）
//
// 响应阶段：
// - onResponse（仅非流式）：ctx.status / ctx.headers（响应头）/ ctx.body（响应 Buffer）
// - onStreamResponse（流式，收到上游响应头后、开始透传前）：ctx.status / ctx.headers（可改响应头/状态码）
// - onStreamChunk（流式，每个数据块）：ctx.chunk（Buffer，可改成新 Buffer/字符串）；ctx.done
//
// 钩子：全部可 async；返回 undefined 就地改 ctx；返回对象按字段覆盖 ctx。
// 执行顺序：onRequest（全部插件）→ 选上游/Key → onUpstream（全部插件）→
//   非流式：请求上游 → onResponse → 缓存/返回；
//   流式（stream:true 或 Accept: text/event-stream）：请求上游 → onStreamResponse → onStreamChunk* → 透传。
// 注意：请求阶段钩子对流式/非流式请求都会执行，可直接修改头/地址/鉴权/请求体（含 stream 参数）。
// 插件运行在服务主进程，可读取密钥库/环境变量；只放你自己信任的插件。
//
// ============================== 通用配置区 ==============================
// 按需改名/改常量，下面示例按配置生效；默认保持原有行为。
const CONFIG = {
  // 鉴权方式：'bearer' | 'x-api-key' | 'both' | 'custom' | 'none'
  authMode: 'both',
  // authMode='custom' 时使用的请求头名（值取 upstreamKey）
  authHeader: 'x-upstream-token',
  // custom 认证值前缀，如 'Bearer '；留空则直接写 upstreamKey
  authPrefix: '',
  // 给上游请求追加的自定义头（示例）：{ 'x-relay-by': 'devflow' }
  extraHeaders: {},
  // 模型名映射（示例）：{ 'client-model': 'upstream-model' }
  modelAlias: {},
  // 客户端未传 temperature 时补默认值；undefined 表示不改
  defaultTemperature: undefined,
  // max_tokens 上限；0 表示不改
  maxTokensCap: 0,
  // 仅当需要把上游地址整体重定向时启用（示例）；函数返回新 URL 字符串或空
  rewriteTarget(ctx) {
    // 例如所有请求改到备用网关：
    // return 'https://backup.example.com' + new URL(ctx.target).pathname + new URL(ctx.target).search;
    return '';
  },
  // 流式透传：一般保持 true；设为 false 会把 JSON 里的 stream 改成 false
  keepStream: true,
};

function applyAuth(headers, key) {
  delete headers.authorization;
  delete headers['x-api-key'];
  delete headers[CONFIG.authHeader];
  if (!key) return;
  if (CONFIG.authMode === 'none') return;
  if (CONFIG.authMode === 'bearer' || CONFIG.authMode === 'both') headers.authorization = `Bearer ${key}`;
  if (CONFIG.authMode === 'x-api-key' || CONFIG.authMode === 'both') headers['x-api-key'] = key;
  if (CONFIG.authMode === 'custom') headers[CONFIG.authHeader] = `${CONFIG.authPrefix || ''}${key}`;
}

export default {
  name: 'llm-proxy-default',
  priority: 500,

  // 可选：只匹配部分请求；返回 false 则本插件跳过
  // match(ctx) { return ctx.path.includes('/chat/completions'); },

  async onRequest(ctx) {
    // —— 示例：修改请求头（鉴权/追踪/协议兼容等）——
    // ctx.headers['x-relay-by'] = 'devflow';
    // ctx.headers['anthropic-version'] = '2023-06-01';
    // delete ctx.headers['x-unwanted'];

    // —— 示例：修改调用地址（路径 / 查询串 / 换上游）——
    // ctx.path = ctx.path.replace('/v1/chat/completions', '/api/paas/v4/chat/completions');
    // ctx.query = 'api-version=2025-01-01';
    // if (ctx.json && String(ctx.json.model || '').startsWith('cheap-')) ctx.providerId = 'local';

    // —— 修改请求内容（JSON body；ctx.setJson 会自动同步 ctx.body 与 content-length）——
    const json = ctx.json;
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      let changed = false;
      if (CONFIG.keepStream === false && json.stream === true) { json.stream = false; changed = true; }
      if (CONFIG.defaultTemperature !== undefined && json.temperature === undefined) {
        json.temperature = CONFIG.defaultTemperature;
        changed = true;
      }
      if (CONFIG.maxTokensCap > 0 && typeof json.max_tokens === 'number' && json.max_tokens > CONFIG.maxTokensCap) {
        json.max_tokens = CONFIG.maxTokensCap;
        changed = true;
      }
      if (CONFIG.modelAlias && typeof json.model === 'string' && CONFIG.modelAlias[json.model]) {
        json.model = CONFIG.modelAlias[json.model];
        changed = true;
      }
      if (changed) ctx.setJson(json);
    }
    // 非 JSON 请求体（如二进制/Form）可直接改：ctx.body = Buffer.from(...);

    // —— 示例：额外请求头（来自 CONFIG）——
    for (const [k, v] of Object.entries(CONFIG.extraHeaders || {})) {
      if (v !== undefined && v !== null && v !== '') ctx.headers[k] = String(v);
    }
  },

  async onUpstream(ctx) {
    const headers = ctx.headers || (ctx.headers = {});
    // 必须清理逐跳/由中转站重算的头
    delete headers.host;
    delete headers['content-length'];

    // 1) 上游鉴权：用选中的上游 key 覆盖客户端带来的鉴权头
    applyAuth(headers, String(ctx.upstreamKey || '').trim());

    // 2) 整体重定向上游地址（适用于路径完全不同的网关；返回新 URL 字符串）
    const rewritten = typeof CONFIG.rewriteTarget === 'function' ? CONFIG.rewriteTarget(ctx) : '';
    if (typeof rewritten === 'string' && rewritten) ctx.target = rewritten;
    // 也可以只改路径/查询串（中转站会按新路径重新拼接 provider.baseURL）：
    // ctx.path = '/v1/chat/completions';
    // ctx.query = '';

    // 3) 按上游/模型微调请求体（对流式/非流式都生效；注意保留 stream 字段）
    // if (ctx.json && typeof ctx.json === 'object') {
    //   ctx.json = { ...ctx.json, user: ctx.user && ctx.user.employeeId };
    //   ctx.body = Buffer.from(JSON.stringify(ctx.json), 'utf8');
    // }
  },

  // 仅非流式响应：可改状态码/响应头/响应体
  // onResponse(ctx) {
  //   ctx.headers = { ...(ctx.headers || {}), 'x-relay-by': 'devflow' };
  //   const text = Buffer.isBuffer(ctx.body) ? ctx.body.toString('utf8') : '';
  //   ctx.body = Buffer.from(text, 'utf8');
  // },

  // 流式响应（收到上游响应头后、开始透传前）：可改响应状态码与响应头
  // onStreamResponse(ctx) {
  //   ctx.headers = { ...(ctx.headers || {}), 'x-relay-by': 'devflow' };
  // },

  // 流式响应（每个 chunk）：可改写 SSE 数据/替换模型名/过滤事件
  // onStreamChunk(ctx) {
  //   if (!Buffer.isBuffer(ctx.chunk)) return;
  //   const text = ctx.chunk.toString('utf8');
  //   ctx.chunk = Buffer.from(text.replace(/"model":"[^"]*"/g, '"model":"relay-model"'), 'utf8');
  // },

  // 可选：缓存策略（仅非流式；返回 null 绕过缓存，或 { key, ttlMs } 覆盖）
  // onCacheKey(ctx) {
  //   return { ttlMs: 60 * 1000 };
  // },
};
