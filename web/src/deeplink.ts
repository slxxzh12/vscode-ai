// 解析 URL 上的 ?open=<绝对路径>（URLSearchParams 会自动解码一次）。
export function parseOpenParam(search: string): string | null {
  const s = search.startsWith('?') ? search.slice(1) : search;
  const v = new URLSearchParams(s).get('open');
  return v ? v : null;
}

export function parseVoidProject(search: string): string | null {
  const s = search.startsWith('?') ? search.slice(1) : search;
  const v = new URLSearchParams(s).get('voidProject');
  return v ? v : null;
}

// void 命令深链：?voidAgent=1 时打开后直接新建一个临时会话 Agent。
export function parseVoidAgent(search: string): boolean {
  const s = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(s).get('voidAgent') === '1';
}

// 会话恢复深链：?sessionid=<会话ID>（兼容 sessionId 写法）。
export function parseSessionParam(search: string): string | null {
  const s = search.startsWith('?') ? search.slice(1) : search;
  const q = new URLSearchParams(s);
  const v = q.get('sessionid') || q.get('sessionId');
  return v ? v.trim() : null;
}

// agent 会话恢复深链的 agent 类型：?agent=<agentId>（兼容 agentId 写法），配合 sessionid 恢复外部 agent 会话。
export function parseAgentParam(search: string): string | null {
  const s = search.startsWith('?') ? search.slice(1) : search;
  const q = new URLSearchParams(s);
  const v = q.get('agent') || q.get('agentId');
  return v ? v.trim() : null;
}
