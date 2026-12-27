// server 侧网关客户端：按需拉起独立网关守护进程（仅在通道启用时），
// 长轮询消费落盘队列、转发回复、同步网关日志/状态；server 重启后复用仍在运行的网关。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_DAEMON = fileURLToPath(new URL('./daemon.js', import.meta.url));

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function readJson(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

export function createChannelGateway({
  dir,
  root = process.cwd(),
  port = 0,
  logger = null,
  daemonPath = DEFAULT_DAEMON,
  spawnFn = spawn,
  fetchFn = (...a) => fetch(...a),
  platform = process.platform,
  nodePath = process.execPath,
} = {}) {
  const gwDir = path.join(dir, 'gateway');
  const infoFile = path.join(gwDir, 'gateway.json');
  let info = null;
  let ensuring = null;

  function logWarn(text) {
    try { logger?.warn?.(`[channel-gateway] ${text}`); } catch { /* ignore */ }
  }

  async function healthCheck(candidate) {
    if (!candidate || !candidate.port || !candidate.token) return false;
    try {
      const r = await fetchFn(`http://127.0.0.1:${candidate.port}/health`, {
        headers: { 'x-df-gateway-token': String(candidate.token) },
        signal: AbortSignal.timeout(1500),
      });
      return !!r.ok;
    } catch { return false; }
  }

  async function waitHealthy(timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const cur = readJson(infoFile);
      if (cur && await healthCheck(cur)) return cur;
      await sleep(150);
    }
    return null;
  }

  function spawnDaemon() {
    const daemonArgs = [daemonPath, '--dir', dir, '--root', root, '--port', String(port || 0)];
    if (platform === 'win32') {
      // wscript 启动后立即退出，node 守护进程脱离当前进程树：
      // dev 重启（taskkill /T）不会杀掉网关；隐藏窗口（Run 第二参数 0）。
      const vbsFile = path.join(gwDir, 'launch.vbs');
      const quote = (s) => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;
      const cmdLine = [nodePath, ...daemonArgs].map(quote).join(' ');
      const vbs = `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "${cmdLine.replace(/"/g, '""')}", 0, False\r\n`;
      fs.writeFileSync(vbsFile, `\uFEFF${vbs}`, 'utf16le');
      const wscript = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'wscript.exe') : 'wscript.exe';
      const child = spawnFn(wscript, ['//nologo', vbsFile], { cwd: root, detached: true, stdio: 'ignore' });
      child?.unref?.();
    } else {
      const child = spawnFn(nodePath, daemonArgs, { cwd: root, detached: true, stdio: 'ignore' });
      child?.unref?.();
    }
  }

  async function ensure() {
    if (ensuring) return ensuring;
    ensuring = (async () => {
      if (info && await healthCheck(info)) return info;
      info = null;
      const existing = readJson(infoFile);
      if (existing && await healthCheck(existing)) {
        info = existing;
        return info;
      }
      try { fs.mkdirSync(gwDir, { recursive: true }); } catch { /* ignore */ }
      spawnDaemon();
      const fresh = await waitHealthy();
      if (!fresh) throw new Error('channel gateway failed to start');
      info = fresh;
      return info;
    })();
    try { return await ensuring; } finally { ensuring = null; }
  }

  async function request(method, urlPath, body = null, { timeoutMs = 10000 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const cur = await ensure();
        const headers = { 'x-df-gateway-token': String(cur.token) };
        let payload;
        if (body != null) {
          headers['Content-Type'] = 'application/json';
          payload = JSON.stringify(body);
        }
        const r = await fetchFn(`http://127.0.0.1:${cur.port}${urlPath}`, {
          method,
          headers,
          ...(payload != null ? { body: payload } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await r.text();
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
        if (!r.ok) {
          const e = new Error(String((data && data.error) || `gateway http ${r.status}`));
          e.status = r.status;
          if (r.status === 401) { info = null; lastErr = e; continue; }
          throw e;
        }
        return data;
      } catch (e) {
        if (e && e.status && e.status !== 401) throw e;
        lastErr = e;
        info = null;
        if (attempt === 0) { await sleep(150); continue; }
        throw e;
      }
    }
    throw lastErr || new Error('gateway request failed');
  }

  async function send(channel, msg) {
    const attachments = Array.isArray(msg?.attachments) ? msg.attachments : [];
    return request('POST', '/send', {
      channel,
      conversationId: String(msg?.conversationId || ''),
      userId: String(msg?.userId || ''),
      text: String(msg?.text || ''),
      extra: msg?.extra && typeof msg.extra === 'object' ? msg.extra : {},
      ...(attachments.length ? { attachments } : {}),
    }, { timeoutMs: 60000 });
  }

  async function reload() {
    return request('POST', '/reload', {}, { timeoutMs: 20000 });
  }

  async function shutdown() {
    const cur = readJson(infoFile) || info;
    info = null;
    if (!cur) return { ok: true };
    try {
      await fetchFn(`http://127.0.0.1:${cur.port}/shutdown`, {
        method: 'POST',
        headers: { 'x-df-gateway-token': String(cur.token) },
        signal: AbortSignal.timeout(3000),
      });
    } catch { /* 已退出 */ }
    return { ok: true };
  }

  function startConsumer(channel, onMessage, { skipBacklog = true } = {}) {
    let stopped = false;
    let aborter = null;
    const startedAt = Date.now();
    const ch = String(channel || '').trim();
    const loop = async () => {
      let backoff = 400;
      while (!stopped) {
        try {
          aborter = new AbortController();
          const cur = await ensure();
          const timeoutMs = 25000;
          const reqSignal = AbortSignal.any([aborter.signal, AbortSignal.timeout(timeoutMs)]);
          const r = await fetchFn(`http://127.0.0.1:${cur.port}/inbox?channel=${encodeURIComponent(ch)}&timeout=20000`, {
            headers: { 'x-df-gateway-token': String(cur.token) },
            signal: reqSignal,
          });
          if (!r.ok) throw new Error(`inbox http ${r.status}`);
          const data = await r.json();
          backoff = 400;
          const msgs = Array.isArray(data.messages) ? data.messages : [];
          if (!msgs.length) continue;
          const ids = [];
          for (const it of msgs) {
            const qid = String(it?.qid || '');
            if (qid) ids.push(qid);
            // 跳过 server 停机期间积压在队列里的旧消息（只 ack 不处理），避免重启后批量补发/群发
            if (skipBacklog && Number(it?.ts) && Number(it.ts) < startedAt) continue;
            try { Promise.resolve(onMessage(it?.msg || {})).catch(() => {}); } catch { /* ignore */ }
          }
          if (ids.length) {
            await request('POST', '/ack', { channel: ch, ids }, { timeoutMs: 5000 }).catch(() => {});
          }
        } catch (e) {
          if (stopped) break;
          try { aborter?.abort(); } catch { /* ignore */ }
          await sleep(backoff);
          backoff = Math.min(backoff * 2, 5000);
        }
      }
    };
    void loop();
    return { stop() { stopped = true; try { aborter?.abort(); } catch { /* ignore */ } } };
  }

  function startMonitor({ onLog = null, onStatus = null } = {}) {
    let stopped = false;
    let after = null;
    const loop = async () => {
      let first = true;
      let backoff = 500;
      while (!stopped) {
        try {
          if (first) {
            const st = await request('GET', '/status', null, { timeoutMs: 5000 });
            after = Number(st.seq) || 0;
            if (st.channels && typeof onStatus === 'function') onStatus(st.channels);
            first = false;
          }
          const r = await request('GET', `/poll?after=${after || 0}`, null, { timeoutMs: 5000 });
          backoff = 500;
          if (typeof r.seq === 'number') {
            if (r.seq < (after || 0)) after = 0;
            else after = r.seq;
          }
          if (Array.isArray(r.logs) && typeof onLog === 'function') {
            for (const it of r.logs) { try { onLog(it); } catch { /* ignore */ } }
          }
          if (r.channels && typeof onStatus === 'function') onStatus(r.channels);
        } catch (e) {
          if (stopped) break;
          first = true;
          await sleep(backoff);
          backoff = Math.min(backoff * 2, 4000);
          let msg = String((e && e.message) || e);
          if (msg) logWarn(`monitor: ${msg}`);
        }
      }
    };
    void loop();
    return { stop() { stopped = true; } };
  }

  return { ensure, request, send, reload, shutdown, startConsumer, startMonitor, healthCheck };
}
