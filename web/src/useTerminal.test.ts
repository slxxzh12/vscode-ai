import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTerminal } from './useTerminal';
import { C2S, S2C } from '@devflow/shared';

class FakeSocket {
  static OPEN = 1;
  readyState: number = FakeSocket.OPEN;
  listeners: Record<string, ((e: any) => void)[]> = {};
  sent: any[] = [];
  closed = false;
  constructor(public url: string) {}
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type: string, fn: any) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.closed = true; }
  fire(type: string, payload?: any) { (this.listeners[type] || []).forEach((f) => f(payload)); }
  emitMessage(msg: any) { this.fire('message', { data: JSON.stringify(msg) }); }
  emitOpen() { this.readyState = FakeSocket.OPEN; this.fire('open'); }
  emitClose() { this.readyState = 3; this.fire('close'); }
}

function makeHook(extra: Record<string, any> = {}) {
  const sockets: FakeSocket[] = [];
  const term = useTerminal({
    url: () => 'ws://t/ws',
    wsFactory: (u: string) => { const s = new FakeSocket(u); sockets.push(s); return s; },
    retryBaseMs: 50, maxRetryMs: 100,
    ...extra,
  });
  return { term, sockets };
}

describe('useTerminal', () => {
  let hook: ReturnType<typeof makeHook>;
  beforeEach(() => { vi.useFakeTimers(); hook = makeHook(); });
  afterEach(() => { vi.useRealTimers(); hook.term.disconnect(); });

  it('connect 后握手 open → 自动发 list', () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    expect(ws.sent.at(-1)!.type).toBe(C2S.LIST);
  });

  it('收 session-list 更新 store.sessions', () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const fake = { id: 's1', name: 'A', state: 'running' as const, cwd: '', projectId: null, cols: 80, rows: 24, exitCode: null };
    ws.emitMessage({ type: S2C.SESSION_LIST, sessions: [fake] });
    expect(hook.term.state.sessions).toHaveLength(1);
    const restored = { ...fake, id: 's2', restored: true, kind: 'agent' as const, agentId: 'opencode' };
    ws.emitMessage({ type: S2C.SESSION_LIST, sessions: [restored] });
    expect(hook.term.state.sessions[0].restored).toBe(true);
    expect(hook.term.state.sessions[0].kind).toBe('agent');
  });

  it('createSession 发 create，事件驱动解析 session-created 并置为 active', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p = hook.term.createSession({ projectId: 'p1', cols: 90, rows: 30, kind: 'agent', agentId: 'opencode', agentCmd: 'opencode' });
    expect(ws.sent.at(-1)!.type).toBe(C2S.CREATE);
    expect(ws.sent.at(-1)).toMatchObject({ kind: 'agent', agentId: 'opencode', agentCmd: 'opencode' });
    const created = { id: 'sX', name: 'X', projectId: 'p1', state: 'running' as const, cwd: '', cols: 90, rows: 30, exitCode: null };
    ws.emitMessage({ type: S2C.SESSION_CREATED, session: created });
    await p;
    expect(hook.term.state.activeSessionId).toBe('sX');
  });

  it('后台会话 session-created 只加入会话列表，不抢占当前激活会话', () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    hook.term.state.activeSessionId = 's_active';
    ws.emitMessage({ type: S2C.SESSION_CREATED, background: true, session: { id: 's_bg', name: '后台会话', projectId: 'p1', state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null } });
    expect(hook.term.state.sessions.some((s) => s.id === 's_bg')).toBe(true);
    expect(hook.term.state.activeSessionId).toBe('s_active');
  });

  it('createSession 收 create-failed 时 reject（不再永久挂起），后续仍可正常创建', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p = hook.term.createSession({ projectId: 'gone', kind: 'agent' });
    ws.emitMessage({ type: S2C.ERROR, code: 'cwd-missing', message: 'working directory does not exist: X' });
    await expect(p).rejects.toMatchObject({ code: 'cwd-missing' });
    // 失败后再建：create 槽已清理，不应被上一次失败影响
    const p2 = hook.term.createSession({ projectId: null, kind: 'shell' });
    ws.emitMessage({ type: S2C.SESSION_CREATED, session: { id: 'sOK', name: 'ok', projectId: null, state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null } });
    await expect(p2).resolves.toMatchObject({ id: 'sOK' });
  });

  it('replay 走 on 事件订阅者', () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    hook.term.state.activeSessionId = 's1';
    const writes: string[] = [];
    hook.term.on(S2C.REPLAY, (m: any) => writes.push(m.data));
    ws.emitMessage({ type: S2C.REPLAY, sessionId: 's1', data: '\x1b[2J\x1b[Htail' });
    expect(writes[0]).toContain('tail');
  });

  it('断线重连: close 后退避重开并重新 start 当前会话', () => {
    hook.term.state.activeSessionId = 's1';
    hook.term.connect();
    const ws0 = hook.sockets[0];
    ws0.emitOpen();
    ws0.emitClose();
    expect(hook.term.state.status).toBe('reconnecting');
    vi.advanceTimersByTime(60);
    expect(hook.sockets.length).toBe(2);
    const ws1 = hook.sockets[1];
    ws1.emitOpen();
    expect(ws1.sent.some((m) => m.type === C2S.START && m.sessionId === 's1')).toBe(true);
  });

  it('disconnect 主动关闭后不自动重连', () => {
    hook.term.connect();
    const ws0 = hook.sockets[0];
    ws0.emitOpen();
    hook.term.disconnect();
    expect(ws0.closed).toBe(true);
    ws0.emitClose();
    vi.advanceTimersByTime(500);
    expect(hook.sockets.length).toBe(1);
  });

  it('restoreSession 发 restore，收 session-created 解析并带 resumed', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p = hook.term.restoreSession('s_old');
    expect(ws.sent.at(-1)).toMatchObject({ type: C2S.RESTORE, sessionId: 's_old' });
    ws.emitMessage({ type: S2C.SESSION_CREATED, requestId: (ws.sent.at(-1) as any).requestId, session: { id: 's_old', name: 'A', projectId: null, state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null, restored: true, kind: 'agent', resumed: false } });
    const s = await p;
    expect(s?.resumed).toBe(false);
    expect(hook.term.state.activeSessionId).toBe('s_old');
  });

  it('restoreSession 透传 name，recreated 标记透传', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p = hook.term.restoreSession('s_gone', { name: '旧会话' });
    expect(ws.sent.at(-1)).toMatchObject({ type: C2S.RESTORE, sessionId: 's_gone', name: '旧会话' });
    ws.emitMessage({ type: S2C.SESSION_CREATED, requestId: (ws.sent.at(-1) as any).requestId, session: { id: 's_gone', name: '旧会话', projectId: null, state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null, recreated: true } });
    const s = await p;
    expect(s?.recreated).toBe(true);
  });

  it('restoreSession 透传 agent 类型（按 agent 会话 ID 恢复）', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p = hook.term.restoreSession('ses_abc', { agent: 'nga' });
    expect(ws.sent.at(-1)).toMatchObject({ type: C2S.RESTORE, sessionId: 'ses_abc', agent: 'nga' });
    ws.emitMessage({ type: S2C.SESSION_CREATED, requestId: (ws.sent.at(-1) as any).requestId, session: { id: 's_new', name: 'ses_abc', projectId: null, state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null, restored: true, kind: 'agent', resumed: true } });
    expect((await p)?.id).toBe('s_new');
  });

  it('restoreSession 收 restore-failed 返回 null', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p = hook.term.restoreSession('ghost');
    ws.emitMessage({ type: S2C.ERROR, code: 'restore-failed', message: 'not-found', requestId: (ws.sent.at(-1) as any).requestId });
    expect(await p).toBe(null);
  });

  it('并发 restoreSession 按 requestId 各自返回，不串结果', async () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    const p1 = hook.term.restoreSession('s_a');
    const req1 = (ws.sent.at(-1) as any).requestId;
    const p2 = hook.term.restoreSession('s_b');
    const req2 = (ws.sent.at(-1) as any).requestId;
    expect(req1).toBeTruthy();
    expect(req2).toBeTruthy();
    expect(req1).not.toBe(req2);
    // 故意乱序返回
    ws.emitMessage({ type: S2C.SESSION_CREATED, requestId: req2, session: { id: 's_b', name: 'B', projectId: null, state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null, restored: true } });
    ws.emitMessage({ type: S2C.SESSION_CREATED, requestId: req1, session: { id: 's_a', name: 'A', projectId: null, state: 'running', cwd: '', cols: 80, rows: 24, exitCode: null, restored: true } });
    expect((await p1)?.id).toBe('s_a');
    expect((await p2)?.id).toBe('s_b');
  });

  it('input/resize 转发到当前连接', () => {
    hook.term.connect();
    const ws = hook.sockets[0];
    ws.emitOpen();
    hook.term.state.activeSessionId = 's1';
    hook.term.input('ls\r');
    expect(ws.sent.at(-1)).toMatchObject({ type: C2S.INPUT, data: 'ls\r' });
    hook.term.input('other\r', 's2');
    expect(ws.sent.at(-1)).toMatchObject({ type: C2S.INPUT, data: 'other\r', sessionId: 's2' });
    hook.term.resize(120, 40);
    expect(ws.sent.at(-1)).toMatchObject({ type: C2S.RESIZE, cols: 120, rows: 40 });
  });

  it('心跳：定时发 PING，收到 PONG 不重连', () => {
    const h = makeHook({ heartbeatMs: 100, pongTimeoutMs: 50 });
    h.term.connect();
    const ws = h.sockets[0];
    ws.emitOpen();
    vi.advanceTimersByTime(100);
    expect(ws.sent.some((m) => m.type === C2S.PING)).toBe(true);
    ws.emitMessage({ type: S2C.PONG });
    vi.advanceTimersByTime(50);
    expect(h.sockets.length).toBe(1);
    h.term.disconnect();
  });

  it('心跳：没收到 PONG 判定断线并重连', () => {
    const h = makeHook({ heartbeatMs: 100, pongTimeoutMs: 50, retryBaseMs: 10, maxRetryMs: 10 });
    h.term.connect();
    const ws0 = h.sockets[0];
    ws0.emitOpen();
    vi.advanceTimersByTime(100);
    expect(ws0.sent.some((m) => m.type === C2S.PING)).toBe(true);
    vi.advanceTimersByTime(50);
    expect(ws0.closed).toBe(true);
    vi.advanceTimersByTime(10);
    expect(h.sockets.length).toBe(2);
    h.term.disconnect();
  });

  it('网络恢复（online）时立即重连', () => {
    const listeners: Record<string, ((e: any) => void)[]> = {};
    const win = {
      addEventListener(t: string, f: any) { (listeners[t] ||= []).push(f); },
      removeEventListener(t: string, f: any) { listeners[t] = (listeners[t] || []).filter((x) => x !== f); },
      fire(t: string) { (listeners[t] || []).forEach((f) => f({})); },
    };
    const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
    const h = makeHook({ win, doc });
    h.term.connect();
    h.sockets[0].emitOpen();
    h.sockets[0].emitClose();
    expect(h.term.state.status).toBe('reconnecting');
    win.fire('online');
    expect(h.sockets.length).toBe(2);
    h.term.disconnect();
  });

  it('页面回到前台（visible）时立即探活发 PING', () => {
    const docListeners: Record<string, ((e: any) => void)[]> = {};
    const doc = {
      visibilityState: 'visible',
      addEventListener(t: string, f: any) { (docListeners[t] ||= []).push(f); },
      removeEventListener(t: string, f: any) { docListeners[t] = (docListeners[t] || []).filter((x) => x !== f); },
      fire(t: string) { (docListeners[t] || []).forEach((f) => f({})); },
    };
    const h = makeHook({ win: null, doc });
    h.term.connect();
    const ws = h.sockets[0];
    ws.emitOpen();
    doc.fire('visibilitychange');
    expect(ws.sent.some((m) => m.type === C2S.PING)).toBe(true);
    h.term.disconnect();
  });
});
