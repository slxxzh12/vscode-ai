// LLM 中转站默认“代理转换逻辑”，用户可直接修改本文件后点击「重载插件」生效。
// 所有转发到上游前的参数/请求头转换都集中在这里；核心 server/llm-proxy.js 只负责鉴权、缓存、选上游与转发。
//
// ctx 字段：
// - providerId / method / path / query：当前上游 id、方法、路径、查询串
// - headers：发往上游的请求头对象（可直接改）
// - body：请求体 Buffer；json：解析后的 JSON（改完记得同步 ctx.body）
// - provider：{ id, name, baseURL, hasKey }
// - upstreamKey：本次选中的上游 API Key（未配置上游 key 时为空字符串）
// - target：目标 URL（字符串）
//
// 钩子：
// - onRequest(ctx)：通用请求转换（改路径/查询串/请求参数/请求头）
// - onUpstream(ctx)：在选定上游与 API Key 之后调用，适合设置鉴权头或按上游微调
// - onCacheKey(ctx)：可选，返回 null 绕过缓存，或 { key, ttlMs } 覆盖缓存策略
export default {
  name: 'llm-proxy-default',
  priority: 500,

  onRequest(ctx) {
    // 在这里改请求参数或请求头，例如：
    // if (ctx.json && typeof ctx.json === 'object') {
    //   if (ctx.json.temperature === undefined) ctx.json.temperature = 0.2;
    //   ctx.body = Buffer.from(JSON.stringify(ctx.json), 'utf8');
    // }
    // ctx.headers['x-relay-by'] = 'devflow';
  },

  onUpstream(ctx) {
    const headers = ctx.headers || (ctx.headers = {});
    delete headers.host;
    delete headers['content-length'];
    const key = String(ctx.upstreamKey || '').trim();
    if (key) {
      headers.authorization = `Bearer ${key}`;
      headers['x-api-key'] = key;
    } else {
      delete headers.authorization;
      delete headers['x-api-key'];
    }
    // 可继续按上游/模型追加参数或请求头；例如限制 max_tokens：
    // if (ctx.json && typeof ctx.json.max_tokens === 'number' && ctx.json.max_tokens > 4096) {
    //   ctx.json.max_tokens = 4096;
    //   ctx.body = Buffer.from(JSON.stringify(ctx.json), 'utf8');
    // }
  },

  // onCacheKey(ctx) {
  //   return { ttlMs: 60 * 1000 };
  // },
};
