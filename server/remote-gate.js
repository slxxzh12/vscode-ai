// 远程访问门禁的纯判定（便于单测；index.js 消费）
export function isPeerRequest(pathname, method) {
  if (method !== 'POST') return false;
  return pathname === '/api/collab/peer' || pathname === '/api/usage/report' || pathname === '/api/usage/multimodal' || pathname === '/api/static-upload';
}

export const LOOPBACK_HOST = '127.0.0.1';
export const PUBLIC_HOST = '0.0.0.0';

// 监听地址解析：只有 master 模式（远程访问开启）才对外绑定；DEVFLOW_HOST 显式配置优先。
export function resolveBindHost({ masterOn = false, envHost = '' } = {}) {
  const env = String(envHost || '').trim();
  if (env) return env;
  return masterOn ? PUBLIC_HOST : LOOPBACK_HOST;
}

// 切换 master 模式后是否需要重启才能改变绑定地址
export function hostRestartNeeded({ current = '', masterOn = false, envHost = '' } = {}) {
  return resolveBindHost({ masterOn, envHost }) !== String(current || '');
}
