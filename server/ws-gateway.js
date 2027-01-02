import { WebSocketServer } from 'ws';
import { C2S, S2C } from '@devflow/shared';

const REPLAY_RESET = '\x1b[2J\x1b[H';

class Conn {
  constructor(ws) {
    this.ws = ws;
    this.alive = true;
    this.startToken = 0;              // 最近一次 START 的序号：快速连点时只生效最后一个
    // ws.data.sessionId 与 conn.sessionId 双向同步（spec §4 / §15.3）
    ws.data = ws.data || { sessionId: null };
  }
  get sessionId() { return this.ws.data.sessionId; }
  set sessionId(v) { this.ws.data.sessionId = v; }
  send(obj) {
    if (!this.alive) return;
    try {
      if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
    } catch { this.alive = false; }
  }
  close() { this.alive = false; try { this.ws.close(); } catch { /* noop */ } }
}

export function createGateway({ httpServer, sessionManager, workflowRunner = null, requireAuthWs = null, restoreSessionById = null, prepareAgentCreate = null, log = console }) {
  const wss = new WebSocketServer({ noServer: true });
  const conns = new Set();

  httpServer.on('upgrade', (req, socket, head) => {
    if (socket.__proxied) return;   // 已被 nginx 反代引擎接管（见 server/index.js）
    let authed = true;
    if (requireAuthWs) { try { authed = !!requireAuthWs(req); } catch { authed = false; } }
    if (!authed) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    let pathname = '/';
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { /* default '/' */ }
    if (pathname !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    ws.data = { sessionId: null };               // spec §4 / §15.3
    const conn = new Conn(ws);
    conns.add(conn);

    const onData = (session, chunk) => {
      if (session.clients.has(conn)) conn.send({ type: S2C.OUTPUT, sessionId: session.id, data: chunk });
    };
    const onExit = (session) => {
      if (session.clients.has(conn)) conn.send({ type: S2C.SESSION_EXITED, sessionId: session.id, exitCode: session.exitCode });
    };
    sessionManager.on('data', onData);
    sessionManager.on('exit', onExit);

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      Promise.resolve(handleMessage(conn, msg)).catch((e) => log.error('ws message failed', e));
    });
    ws.on('close', () => {
      sessionManager.detachAll(conn);
      sessionManager.off('data', onData);
      sessionManager.off('exit', onExit);
      conn.alive = false;
      conns.delete(conn);
    });
    ws.on('error', () => { conn.alive = false; });
  });

  function replay(conn, session, data = session.ring.content) {
    conn.send({ type: S2C.REPLAY, sessionId: session.id, data: REPLAY_RESET + (data || '') });
  }

  // 取会话完整屏幕快照（TUI 只输出局部 diff，环形缓冲区尾部无法还原画面）；失败回退空串由调用方兜底。
  async function screenSnapshot(session) {
    if (!session || typeof sessionManager.replaySnapshot !== 'function') return '';
    try { return await sessionManager.replaySnapshot(session.id); } catch { return ''; }
  }

  // 刷新/重连后客户端重新 START 会话：若有正在运行/暂停中的工作流，把连接重新绑定到该 run
  // 并把当前快照补发一次，否则后续 WF_STATUS 仍会发往已断开的旧连接、页面进度条永久消失。
  function resumeWorkflow(conn, sessionId) {
    if (!workflowRunner || !sessionId || typeof workflowRunner.activeRunForSession !== 'function') return;
    const run = workflowRunner.activeRunForSession(sessionId);
    if (!run) return;
    workflowRunner.attachConn(run.runId, conn);
    conn.send({ type: S2C.WF_STATUS, run: run.snapshot() });
  }

  async function handleMessage(conn, msg) {
    switch (msg.type) {
      case C2S.LIST:
        conn.send({ type: S2C.SESSION_LIST, sessions: sessionManager.list() });
        break;
      case C2S.CREATE:
        // 新建 Agent 前先准备好工作目录的文档约束（.void 规范 + AGENTS.md 引用），确保 Agent 启动即读到。
        if ((msg.kind || 'shell') === 'agent' && prepareAgentCreate) {
          try { prepareAgentCreate(msg); } catch (e) { log.warn?.('prepareAgentCreate failed', (e && e.message) || e); }
        }
        sessionManager.create({
          projectId: msg.projectId || null, cwd: msg.cwd || null,
          cols: msg.cols || 80, rows: msg.rows || 24,
          kind: msg.kind || 'shell', agentId: msg.agentId || null, agentCmd: msg.agentCmd || null,
        }).then((session) => {
          sessionManager.setActive(session.id, conn);
          conn.send({ type: S2C.SESSION_CREATED, session: sessionManager.summary(session) });
          replay(conn, session);
        }).catch((err) => {
          log.error('create failed', err);
          conn.send({ type: S2C.ERROR, code: (err && err.code) || 'create-failed', message: String(err && err.message || err) });
        });
        break;
      case C2S.START: {
        const session = sessionManager.get(msg.sessionId);
        if (!session) { conn.send({ type: S2C.ERROR, code: 'not-found', message: 'session not found' }); break; }
        if (session.state === 'exited') { conn.send({ type: S2C.ERROR, code: 'exited', message: 'session has exited' }); break; }
        // 同一连接快速连点页签：只让最后一个 START 生效，避免慢的旧快照回放过期会话
        conn.startToken += 1;
        const token = conn.startToken;
        const prevSid = conn.sessionId;
        conn.sessionId = session.id;   // 等待快照期间输入即路由到新会话（此时还未加入 clients，输出暂不转发）
        // 快照在 setActive 之前取：等待期间目标会话的输出不会转发给本连接，回放与实时输出不会交错丢失/重复
        const data = await screenSnapshot(session);
        if (conn.startToken !== token) break;
        const cur = sessionManager.get(session.id);
        if (!cur || cur.state === 'exited') {
          if (conn.sessionId === session.id) conn.sessionId = prevSid;
          conn.send({ type: S2C.ERROR, code: cur ? 'exited' : 'not-found', message: cur ? 'session has exited' : 'session not found' });
          break;
        }
        sessionManager.setActive(session.id, conn);
        replay(conn, session, data);
        resumeWorkflow(conn, session.id);
        break;
      }
      case C2S.INPUT: {
        const sid = msg.sessionId || conn.sessionId;
        if (sid) sessionManager.write(sid, msg.data);
        break;
      }
      case C2S.RESIZE:
        if (conn.sessionId) sessionManager.resize(conn.sessionId, msg.cols, msg.rows);
        break;
      case C2S.STOP:
        sessionManager.detachAll(conn);
        break;
      case C2S.KILL:
        if (sessionManager.kill(msg.sessionId) && conn.sessionId === msg.sessionId) conn.sessionId = null;
        break;
      case C2S.RESTORE: {
        const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
        const agent = typeof msg.agent === 'string' ? msg.agent.trim() : '';
        const r = restoreSessionById ? await restoreSessionById(msg.sessionId, { name: msg.name, ...(agent ? { agent } : {}) }) : null;
        if (!r || !r.ok) {
          conn.send({ type: S2C.ERROR, code: 'restore-failed', message: (r && r.reason) || 'not-found', ...(requestId ? { requestId } : {}) });
          break;
        }
        const data = await screenSnapshot(r.session);
        sessionManager.setActive(r.session.id, conn);
        const summary = sessionManager.summary(r.session);
        if (r.recreated) summary.recreated = true;
        conn.send({ type: S2C.SESSION_CREATED, session: summary, ...(requestId ? { requestId } : {}) });
        replay(conn, r.session, data);
        resumeWorkflow(conn, r.session.id);
        break;
      }
      case C2S.PING:
        conn.send({ type: S2C.PONG });
        break;
      default:
        if (workflowRunner) handleWorkflow(conn, msg);
        break;
    }
  }

  function handleWorkflow(conn, msg) {
    switch (msg.type) {
      case C2S.WF_LIST:
        conn.send({ type: S2C.WF_LIST_RESULT, workflows: workflowRunner.list() });
        break;
      case C2S.WF_RUN: {
        const res = msg.all
          ? workflowRunner.startAll({ workflowId: msg.workflowId, sessionId: msg.sessionId, finalStatus: 'done' })
          : msg.groupAnchor
            ? workflowRunner.startGroup({ workflowId: msg.workflowId, groupAnchor: msg.groupAnchor, sessionId: msg.sessionId })
            : workflowRunner.start(msg.workflowId, msg.sessionId);
        if (!res.ok) { conn.send({ type: S2C.ERROR, code: res.code, message: res.message }); break; }
        workflowRunner.attachConn(res.run.runId, conn);
        conn.send({ type: S2C.WF_STARTED, run: res.run.snapshot() });
        conn.send({ type: S2C.WF_STATUS, run: res.run.snapshot() });
        break;
      }
      case C2S.WF_NEXT: {
        const run = workflowRunner.get(msg.runId);
        if (!run) { conn.send({ type: S2C.ERROR, code: 'not-found', message: 'run not found' }); break; }
        run.advance();
        conn.send({ type: S2C.WF_STATUS, run: run.snapshot() });
        break;
      }
      case C2S.WF_ABORT: {
        const run = workflowRunner.get(msg.runId);
        if (!run) { conn.send({ type: S2C.ERROR, code: 'not-found', message: 'run not found' }); break; }
        run.abort();
        conn.send({ type: S2C.WF_STATUS, run: run.snapshot() });
        break;
      }
      case C2S.WF_ROLLBACK: {
        const ok = workflowRunner.rollback(msg.runId, msg.stepId);
        if (!ok) { conn.send({ type: S2C.ERROR, code: 'not-found', message: 'run or step not found' }); break; }
        const run = workflowRunner.get(msg.runId);
        conn.send({ type: S2C.WF_STATUS, run: run.snapshot() });
        break;
      }
    }
  }

  if (workflowRunner) {
    workflowRunner.onStatus((run) => {
      const c = workflowRunner.connOf(run.runId);
      const finished = run.status === 'done' || run.status === 'aborted';
      if (c) {
        if (finished) c.send({ type: S2C.WF_FINISHED, runId: run.runId, status: run.status });
        c.send({ type: S2C.WF_STATUS, run: run.snapshot() });
        return;
      }
      // 定时触发的运行没有发起连接 → 广播给所有连接
      for (const conn of conns.values()) {
        if (finished) conn.send({ type: S2C.WF_FINISHED, runId: run.runId, status: run.status });
        conn.send({ type: S2C.WF_STATUS, run: run.snapshot() });
      }
    });
  }

  return { conns, handleMessage, wss, close: () => wss.close() };
}
