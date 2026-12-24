import { reactive } from 'vue';
import { C2S, S2C } from '@devflow/shared';

export type ConnStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';
export interface SessionSummary { id: string; name: string; projectId: string | null; state: 'running' | 'exited'; cwd: string; cols: number; rows: number; exitCode: number | null; createdAt?: number; lastActiveAt?: number; kind?: 'agent' | 'shell' | 'workflow'; agentId?: string | null; agentSessionId?: string | null; launchCommand?: string | null; restored?: boolean; resumed?: boolean; recreated?: boolean; background?: boolean; }
export type Handler = (msg: any) => void;

export interface UseTerminalOptions {
  url?: () => string;
  wsFactory?: (url: string) => any;
  retryBaseMs?: number;
  maxRetryMs?: number;
  heartbeatMs?: number;                                   // 应用层心跳间隔（0 关闭）
  pongTimeoutMs?: number;                                 // 发出 PING 后等 PONG 的超时，超时即判定断线
  bindWindowEvents?: boolean;                             // 是否监听 online/visibilitychange/focus（默认开）
  win?: any;                                              // 可注入的 window（测试用）
  doc?: any;                                              // 可注入的 document（测试用）
  onStatusChange?: (s: ConnStatus) => void;
}

export function useTerminal(opts: UseTerminalOptions = {}) {
  const WS_CONNECTING = 0;
  const WS_OPEN = 1;
  const url = opts.url || (() => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  const wsFactory = opts.wsFactory || ((u: string) => new WebSocket(u));
  const retryBaseMs = opts.retryBaseMs ?? 1000;
  const maxRetryMs = opts.maxRetryMs ?? 10000;
  const heartbeatMs = opts.heartbeatMs ?? 15000;
  const pongTimeoutMs = opts.pongTimeoutMs ?? 8000;

  const state = reactive({
    status: 'idle' as ConnStatus,
    sessions: [] as SessionSummary[],
    activeSessionId: null as string | null,
    error: '' as string,
  });

  let ws: any = null;
  let manualClose = false;
  let retry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let hbTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  let eventsBound = false;
  let evWin: any = null;
  let evDoc: any = null;
  const handlers = new Map<string, Set<Handler>>();
  let listResolve: ((s: SessionSummary[]) => void) | null = null;
  let createdResolve: ((s: SessionSummary) => void) | null = null;
  let createdReject: ((e: Error) => void) | null = null;
  const restorePending = new Map<string, (s: SessionSummary | null) => void>();
  let onOutputCb: ((data: string) => void) | null = null;
  let onReplayCb: ((data: string) => void) | null = null;

  function setStatus(s: ConnStatus) { state.status = s; opts.onStatusChange?.(s); }
  function emit(type: string, msg: any) { handlers.get(type)?.forEach((h) => h(msg)); }
  const outbox: any[] = [];
  function send(type: string, payload: Record<string, unknown> = {}) {
    const m = { type, ...payload };
    if (ws && ws.readyState === WS_OPEN) ws.send(JSON.stringify(m));
    else outbox.push(m);                 // 未连上先排队，open 后 flush
  }
  function flushOutbox() { while (outbox.length) { const m = outbox.shift(); if (ws && ws.readyState === WS_OPEN) ws.send(JSON.stringify(m)); } }

  // —— 心跳：发 PING，等 PONG；超时说明连接半死（半开/网络断但没收到 close），主动重连 ——
  function markAlive() { if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; } }
  function heartbeatTick() {
    if (!ws || ws.readyState !== WS_OPEN) return;
    send(C2S.PING);
    if (pongTimer) clearTimeout(pongTimer);
    pongTimer = setTimeout(() => {
      pongTimer = null;
      if (ws && ws.readyState === WS_OPEN) dropAndReconnect();
    }, pongTimeoutMs);
  }
  function startHeartbeat() {
    stopHeartbeat();
    if (heartbeatMs > 0) hbTimer = setInterval(heartbeatTick, heartbeatMs);
  }
  function stopHeartbeat() {
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
    if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
  }

  // —— 重连调度 ——
  function scheduleReconnect() {
    if (manualClose) return;
    const delay = Math.min(retryBaseMs * 2 ** retry, maxRetryMs);
    retry += 1;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
  }
  function dropAndReconnect() {
    stopHeartbeat();
    const sock = ws;
    ws = null;
    if (sock) { try { sock.close(); } catch { /* ignore */ } }
    if (manualClose) return;
    setStatus('reconnecting');
    scheduleReconnect();
  }

  // —— 页面事件兜底：网络恢复/切回前台/聚焦时，若未连上就重连，已连上就立即探活 ——
  function resolveTargets() {
    if (opts.bindWindowEvents === false) return { win: null, doc: null };
    const win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
    const doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
    return { win, doc };
  }
  function nudge() {
    if (manualClose) return;
    if (!ws || ws.readyState !== WS_OPEN) { connect(); return; }
    heartbeatTick();
  }
  function onOnline() { if (manualClose) return; retry = 0; nudge(); }
  function onFocus() { nudge(); }
  function onVisible() {
    if (evDoc && (evDoc.visibilityState === 'hidden' || evDoc.hidden === true)) return;
    nudge();
  }
  function bindEvents() {
    if (eventsBound) return;
    const { win, doc } = resolveTargets();
    if (!win && !doc) return;
    eventsBound = true;
    evWin = win;
    evDoc = doc;
    win?.addEventListener?.('online', onOnline);
    win?.addEventListener?.('focus', onFocus);
    doc?.addEventListener?.('visibilitychange', onVisible);
  }
  function unbindEvents() {
    if (!eventsBound) return;
    try {
      evWin?.removeEventListener?.('online', onOnline);
      evWin?.removeEventListener?.('focus', onFocus);
      evDoc?.removeEventListener?.('visibilitychange', onVisible);
    } catch { /* ignore */ }
    eventsBound = false;
    evWin = null;
    evDoc = null;
  }

  function onOpen() {
    retry = 0;
    setStatus('open');
    flushOutbox();
    send(C2S.LIST);
    if (state.activeSessionId) send(C2S.START, { sessionId: state.activeSessionId });
    startHeartbeat();
  }
  function onClose() {
    stopHeartbeat();
    setStatus(manualClose ? 'closed' : 'reconnecting');
    if (manualClose) return;
    scheduleReconnect();
  }
  function onMessage(raw: string) {
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case S2C.SESSION_LIST:
        state.sessions = msg.sessions || [];
        listResolve?.(state.sessions); listResolve = null;
        emit(S2C.SESSION_LIST, msg); break;
      case S2C.SESSION_CREATED: {
        state.sessions = state.sessions.filter((s) => s.id !== msg.session.id).concat([msg.session]);
        if (!msg.background) state.activeSessionId = msg.session.id;
        createdResolve?.(msg.session); createdResolve = null; createdReject = null;
        const rid = String(msg.requestId || '');
        const restore = rid ? restorePending.get(rid) : null;
        if (restore) { restorePending.delete(rid); restore(msg.session); }
        emit(S2C.SESSION_CREATED, msg); break;
      }
      case S2C.SESSION_EXITED: {
        const s = state.sessions.find((x) => x.id === msg.sessionId);
        if (s) s.state = 'exited';
        break;
      }
      case S2C.OUTPUT: if (msg.sessionId === state.activeSessionId) { onOutputCb?.(msg.data); emit(S2C.OUTPUT, msg); } break;
      case S2C.REPLAY: if (msg.sessionId === state.activeSessionId) { onReplayCb?.(msg.data); emit(S2C.REPLAY, msg); } break;
      case S2C.ERROR:
        state.error = `${msg.code}: ${msg.message}`;
        if (msg.code === 'restore-failed') {
          const rid = String(msg.requestId || '');
          const restore = rid ? restorePending.get(rid) : null;
          if (restore) { restorePending.delete(rid); restore(null); }
        }
        // create 失败必须让 await createSession 落地（否则调用方永久挂起、界面无任何反馈）
        if (createdReject) {
          const reject = createdReject;
          createdReject = null; createdResolve = null;
          const err = new Error(String(msg.message || msg.code || 'create-failed'));
          (err as Error & { code?: string }).code = msg.code || 'create-failed';
          reject(err);
        }
        emit(S2C.ERROR, msg); break;
      default: emit(msg.type, msg); break;
    }
  }

  function connect() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (ws && (ws.readyState === WS_CONNECTING || ws.readyState === WS_OPEN)) return;
    manualClose = false;
    setStatus('connecting');
    bindEvents();
    const sock = wsFactory(url());
    ws = sock;
    sock.addEventListener('open', () => { if (ws !== sock) return; onOpen(); });
    sock.addEventListener('message', (e: any) => { if (ws !== sock) return; markAlive(); onMessage(e.data); });
    sock.addEventListener('close', () => { if (ws !== sock) return; ws = null; onClose(); });
    sock.addEventListener('error', () => { /* close 会触发重连 */ });
  }

  return {
    state,
    connect,
    disconnect() {
      manualClose = true;
      outbox.length = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      stopHeartbeat();
      unbindEvents();
      const sock = ws;
      ws = null;
      if (sock) { try { sock.close(); } catch { /* noop */ } }
    },
    send,
    on(type: string, h: Handler): () => void {
      let s = handlers.get(type);
      if (!s) { s = new Set(); handlers.set(type, s); }
      s.add(h);
      return () => { s!.delete(h); };
    },
    setOutput(activeSessionId: string | null) { state.activeSessionId = activeSessionId; },
    input(data: string, sessionId: string | null = null) { send(C2S.INPUT, { data, sessionId }); },
    resize(cols: number, rows: number) { send(C2S.RESIZE, { cols, rows }); },
    stop() { send(C2S.STOP); state.activeSessionId = null; },
    killSession(id: string) {
      send(C2S.KILL, { sessionId: id });
      state.sessions = state.sessions.filter((s) => s.id !== id);
      if (state.activeSessionId === id) state.activeSessionId = null;
    },
    switchTo(id: string) { state.activeSessionId = id; send(C2S.START, { sessionId: id }); },
    restoreSession(id: string, opts: { name?: string; agent?: string } = {}) {
      const requestId = `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      send(C2S.RESTORE, { sessionId: id, name: opts.name, ...(opts.agent ? { agent: opts.agent } : {}), requestId });
      return new Promise<SessionSummary | null>((resolve) => { restorePending.set(requestId, resolve); });
    },
    createSession(input: { projectId?: string | null; cwd?: string | null; cols?: number; rows?: number; kind?: 'agent' | 'shell'; agentId?: string | null; agentCmd?: string | null }) {
      send(C2S.CREATE, { ...input });
      return new Promise<SessionSummary>((resolve, reject) => { createdResolve = resolve; createdReject = reject; });
    },
    listSessions() {
      send(C2S.LIST);
      return new Promise<SessionSummary[]>((resolve) => { listResolve = resolve; });
    },
    bindIO(cb: { output: (d: string) => void; replay: (d: string) => void }) { onOutputCb = cb.output; onReplayCb = cb.replay; },
  };
}
