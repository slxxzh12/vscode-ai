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
