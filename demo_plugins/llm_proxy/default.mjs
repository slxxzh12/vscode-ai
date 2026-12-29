// JS 代理供应商共用插件（所有 JS 代理供应商都走这份代码，按 ctx.providerId 区分）。
// 修改后在中转站面板点「重载插件」即生效；网页会读取这里导出的 providerName 显示名称、models 函数获取全部模型、读取 endpoints 展示模型接口列表。
// 代理请求时执行 proxy(ctx)：ctx 带供应商 id、命中的接口、模型/模型类型、用户信息和用户原始请求；
// 用 ctx.forward(url, { method, headers, body }) 转发到上游 LLM，流式响应（SSE）会原样透传给客户端。
// 详细 ctx 字段见 server/proxy/llm-proxy.js 的 handleJsProxy。

// ============================== 配置区 ==============================
const CONFIG = {
  // 每个 JS 代理供应商的上游 LLM 连接与显示名称（key 是供应商 id）；未配置时用 default。
  providers: {
    // 'my-js-proxy': { name: '我的 JS 代理', baseURL: 'https://api.example.com', apiKey: '<your-upstream-key>' },
  },
  default: { name: 'JS代理', baseURL: 'https://api.example.com', apiKey: '' },
  // 上游鉴权方式：'bearer' | 'x-api-key' | 'both' | 'custom' | 'none'
  authMode: 'bearer',
  authHeader: 'x-upstream-token',
  authPrefix: '',
  extraHeaders: {},
  modelAlias: {},
};

// ============================== 供应商名称 ==============================
// 网页显示的供应商名称从这里读取（不再在界面手填）；可按 providerId 返回不同名称。
export function providerName(providerId) {
  const up = upstreamFor(providerId);
  return String(up.name || 'JS代理').trim() || 'JS代理';
}

// ============================== 模型列表 ==============================
// 所有涉及的模型都从该函数获取：按接口类型（chat/image/embedding/audio/rerank...）分组返回模型名列表。
export function models(providerId) {
  return {
    chat: ['replace-with-your-model'],
    embedding: ['replace-with-your-embedding-model'],
  };
}

// ============================== 模型接口列表 ==============================
// 网页直接展示「类型 / 方法 / 路径 / 模型」；模型列来自上面的 models 函数按 type 匹配。
export const endpoints = [
  { type: 'chat', method: 'POST', path: '/v1/chat/completions' },
  { type: 'embedding', method: 'POST', path: '/v1/embeddings' },
];

function upstreamFor(providerId) {
  return (CONFIG.providers && CONFIG.providers[providerId]) || CONFIG.default || {};
}

function applyAuth(headers, key) {
  delete headers.authorization;
  delete headers['x-api-key'];
  delete headers[CONFIG.authHeader];
  if (!key || CONFIG.authMode === 'none') return;
  if (CONFIG.authMode === 'bearer' || CONFIG.authMode === 'both') headers.authorization = `Bearer ${key}`;
  if (CONFIG.authMode === 'x-api-key' || CONFIG.authMode === 'both') headers['x-api-key'] = key;
  if (CONFIG.authMode === 'custom') headers[CONFIG.authHeader] = `${CONFIG.authPrefix || ''}${key}`;
}

export default {
  name: 'llm-proxy-default',
  priority: 500,
  providerName,
  models,
  endpoints,

  // JS 代理供应商请求入口：ctx.providerId 区分供应商，ctx.path 是请求路径，ctx.json/ctx.body 是用户请求。
  async proxy(ctx) {
    const up = upstreamFor(ctx.providerId);
    const base = String(up.baseURL || '').replace(/\/+$/, '');
    const url = `${base}${ctx.path}${ctx.query ? `?${ctx.query}` : ''}`;
    const headers = { ...ctx.headers };
    applyAuth(headers, up.apiKey || '');
    for (const [k, v] of Object.entries(CONFIG.extraHeaders || {})) {
      if (v !== undefined && v !== null && v !== '') headers[k] = String(v);
    }
    let body = ctx.body;
    if (ctx.json && typeof ctx.json === 'object' && !Array.isArray(ctx.json)) {
      const json = { ...ctx.json };
      if (typeof json.model === 'string' && CONFIG.modelAlias[json.model]) json.model = CONFIG.modelAlias[json.model];
      body = Buffer.from(JSON.stringify(json), 'utf8');
    }
    return ctx.forward(url, { method: ctx.method, headers, body });
  },

  // 普通供应商的转换钩子保留（不改变现有中转站行为）。
  async onRequest(ctx) {
    const json = ctx.json;
    if (!json || typeof json !== 'object' || Array.isArray(json)) return;
    if (typeof json.model === 'string' && CONFIG.modelAlias[json.model]) {
      ctx.setJson({ ...json, model: CONFIG.modelAlias[json.model] });
    }
  },

  async onUpstream(ctx) {
    const headers = ctx.headers || (ctx.headers = {});
    delete headers.host;
    delete headers['content-length'];
    applyAuth(headers, String(ctx.upstreamKey || '').trim());
  },
};
