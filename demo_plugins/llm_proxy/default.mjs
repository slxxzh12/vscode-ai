// ============================== JS 代理插件（模板，照抄即可写新的） ==============================
// 插件就是一个 .mjs 文件，导出 4 样东西：
//   providerName(providerId) -> 网页显示的供应商名称
//   models(providerId)       -> 模型列表，按类型分组：{ chat: ['m1'], embedding: ['e1'] }
//   endpoints                -> 接口列表：[{ type, method, path }]（网页按它展示「模型接口」）
//   default                  -> { name, priority, providerName, models, endpoints, async proxy(ctx) }
//
// 新插件最简骨架（复制下面这段改改就能用）：
//   export function providerName() { return '我的代理'; }
//   export function models() { return { chat: ['my-model'] }; }
//   export const endpoints = [{ type: 'chat', method: 'POST', path: '/v1/chat/completions' }];
//   export default {
//     name: 'my-proxy', priority: 100, providerName, models, endpoints,
//     async proxy(ctx) {
//       return ctx.forward('https://api.example.com/v1/chat/completions', {
//         method: ctx.method,
//         headers: { ...ctx.headers, authorization: 'Bearer <your-key>' },
//         body: ctx.body,
//       });
//     },
//   };
//
// proxy(ctx) 可用字段：ctx.providerId / method / path / query / headers / body / json / user
//   ctx.forward(url, { method, headers, body })  转发上游（流式 SSE 会原样透传）
//   ctx.send(status, headers, body)              自己直接返回响应
//
// 本文件是可直接运行的样例：配置从 env/llm_proxy.env 读取（不入库），照抄 env 里的键：
//   LLM_PROXY_NAME=DeepSeek JS代理
//   LLM_PROXY_BASE_URL=https://api.deepseek.com/v1
//   LLM_PROXY_API_KEY=<your-upstream-key>
//   LLM_PROXY_MODELS=deepseek-v4-flash,deepseek-v4-pro
//   LLM_PROXY_AUTH_MODE=bearer
//   改完点「重新读取」生效。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..', '..');

// ---------- ① 读配置（照抄即可；换配置来源就改这里） ----------
function envFileCandidates() {
  const out = [
    process.env.DEVFLOW_LLM_PROXY_ENV,
    path.join(HERE, '.env'),
    path.join(APP_ROOT, 'env', 'llm_proxy.env'),
    path.join(APP_ROOT, 'env', '.env'),
    path.join(process.cwd(), 'env', 'llm_proxy.env'),
  ];
  let port = String(process.env.DEVFLOW_PORT || '').trim();
  if (!port) {
    try { port = fs.readFileSync(path.join(APP_ROOT, 'data', 'port.txt'), 'utf8').trim(); } catch { /* ignore */ }
  }
  port = port || '22222';
  const homes = [];
  if (process.env.DEVFLOW_DATA_HOME) homes.push(path.resolve(process.env.DEVFLOW_DATA_HOME));
  if (process.platform === 'win32') homes.push(path.join(process.env.USERPROFILE || os.homedir(), '.local', 'share', 'void'));
  else homes.push(path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'void'));
  for (const home of homes) {
    out.push(path.join(home, 'ports', port, 'env', 'llm_proxy.env'));
    out.push(path.join(home, 'ports', port, 'env', '.env'));
  }
  return out;
}

function readEnv() {
  const file = [...new Set(envFileCandidates())].find((f) => f && fs.existsSync(f)) || '';
  const env = {};
  if (!file) return { file, env };
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { file, env }; }
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    const i = s.indexOf('=');
    if (!s || s.startsWith('#') || i <= 0) continue;
    let v = s.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    env[s.slice(0, i).trim()] = v;
  }
  return { file, env };
}

const { env: ENV } = readEnv();
const CONFIG = {
  name: ENV.LLM_PROXY_NAME || 'JS Proxy',
  baseURL: (ENV.LLM_PROXY_BASE_URL || '').replace(/\/+$/, ''),
  apiKey: ENV.LLM_PROXY_API_KEY || '',
  models: String(ENV.LLM_PROXY_MODELS || 'deepseek-v4-flash').split(',').map((m) => m.trim()).filter(Boolean),
  authMode: ENV.LLM_PROXY_AUTH_MODE || 'bearer',
};

// ---------- ② 返回给网页的 3 个导出（仿写时按需改返回值） ----------
// 样例返回 'DeepSeek JS代理'；providerId 为当前唯一 JS 代理供应商的 id。
export function providerName() {
  return CONFIG.name;
}

// 样例返回 { chat: ['deepseek-flash', 'deepseek-v4-pro'] }；有向量模型就加 embedding: ['e1']
export function models() {
  return { chat: CONFIG.models };
}

// 样例：type 要和 models() 的分组 key 对应；网页按 type 把模型对到接口上
export const endpoints = [
  { type: 'chat', method: 'POST', path: '/v1/chat/completions' },
];

// ---------- ③ 转发上游（仿写时主要改这里） ----------
function upstreamUrl(reqPath, query) {
  // 样例：BASE_URL=https://api.deepseek.com/v1 + path=/v1/chat/completions -> 不重复拼 /v1
  const base = new URL(CONFIG.baseURL);
  const basePath = base.pathname.replace(/\/+$/, '');
  const p = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
  const pathname = basePath && p.startsWith(`${basePath}/`) ? p : `${basePath}${p}`;
  return `${base.origin}${pathname}${query ? `?${query}` : ''}`;
}

function upstreamHeaders(incoming) {
  // 把客户端带来的中转 JWT 换成上游 key：默认 Bearer，可配 x-api-key
  const headers = { ...incoming };
  delete headers.host;
  delete headers['content-length'];
  delete headers.authorization;
  delete headers['x-api-key'];
  if (!CONFIG.apiKey) return headers;
  if (CONFIG.authMode === 'x-api-key') headers['x-api-key'] = CONFIG.apiKey;
  else headers.authorization = `Bearer ${CONFIG.apiKey}`;
  return headers;
}

export default {
  name: 'llm-proxy-default', // 插件名（可改）
  priority: 500,             // 越小越先加载
  providerName,
  models,
  endpoints,

  // 样例：请求原样转发上游；要改写请求/响应、加额外接口，直接在这个 proxy(ctx) 里加逻辑
  async proxy(ctx) {
    if (!CONFIG.baseURL) {
      return ctx.send(500, { 'content-type': 'application/json; charset=utf-8' }, {
        error: 'llm-proxy-not-configured',
        message: 'LLM_PROXY_BASE_URL is missing; set it in env/llm_proxy.env',
      });
    }
    const reqPath = String(ctx.path || '/').split('?')[0];
    return ctx.forward(upstreamUrl(reqPath, ctx.query), {
      method: ctx.method,
      headers: upstreamHeaders(ctx.headers),
      body: ctx.body,
    });
  },
};
