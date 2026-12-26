// 附加监听端口统一从主端口起连续向上分配（主端口 +1、+2、+3、+4…），
// 避免主端口被修改后与写死的固定端口冲突。
export const DEFAULT_MAIN_PORT = 22222;
// 各内建服务相对主端口的偏移：LLM 中转、Nginx 反向代理、AI 网站/静态站点、通道网关
export const PORT_OFFSETS = Object.freeze({ llmRelay: 1, proxy: 2, site: 3, gateway: 4 });

export function resolveDefaultPorts(mainPort = DEFAULT_MAIN_PORT) {
  const n = Number(mainPort);
  const maxBase = 65535 - PORT_OFFSETS.gateway;
  const base = Number.isInteger(n) && n >= 1 && n <= maxBase ? n : DEFAULT_MAIN_PORT;
  return {
    main: base,
    llmRelay: base + PORT_OFFSETS.llmRelay,
    proxy: base + PORT_OFFSETS.proxy,
    site: base + PORT_OFFSETS.site,
    gateway: base + PORT_OFFSETS.gateway,
  };
}

// 兼容导出：默认主端口 22222 对应的默认端口
export const LLM_RELAY_DEFAULT_PORT = resolveDefaultPorts(DEFAULT_MAIN_PORT).llmRelay;
export const NGINX_DEFAULT_PORT = resolveDefaultPorts(DEFAULT_MAIN_PORT).proxy;
export const AI_SITE_DEFAULT_PORT = resolveDefaultPorts(DEFAULT_MAIN_PORT).site;
export const DEFAULT_STATIC_SITE_PREFIX = '/void';
export const NGINX_SAMPLE_REWRITES = Object.freeze([
  Object.freeze({ from: '/rest/v1', to: '/v1' }),
  Object.freeze({ from: '/v2', to: '/v1' }),
]);

export const C2S = Object.freeze({
  LIST: 'list', CREATE: 'create', START: 'start', INPUT: 'input',
  RESIZE: 'resize', STOP: 'stop', KILL: 'kill', PING: 'ping', RESTORE: 'restore',
  WF_LIST: 'wf-list', WF_RUN: 'wf-run', WF_NEXT: 'wf-next', WF_ABORT: 'wf-abort',
  WF_ROLLBACK: 'wf-rollback',
});
export const S2C = Object.freeze({
  OUTPUT: 'output', REPLAY: 'replay', SESSION_CREATED: 'session-created',
  SESSION_LIST: 'session-list', SESSION_EXITED: 'session-exited',
  ERROR: 'error', PONG: 'pong',
  WF_LIST_RESULT: 'wf-list-result', WF_STARTED: 'wf-started',
  WF_STATUS: 'wf-status', WF_FINISHED: 'wf-finished',
  CONFIG_CHANGED: 'config-changed',
});
