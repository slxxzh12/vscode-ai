import fs from 'node:fs';
import path from 'node:path';

function isoNow(now) {
  const d = typeof now === 'function' ? now() : now;
  return d instanceof Date ? d.toISOString() : new Date().toISOString();
}

export function createAccessLog({ file = '', logger = null, now = () => new Date() } = {}) {
  let queue = Promise.resolve();
  let warned = false;

  function log(entry = {}) {
    const rec = {
      time: isoNow(now),
      proxy: String(entry.proxy || ''),
      method: String(entry.method || ''),
      url: String(entry.url || ''),
      userId: String(entry.userId || ''),
      status: Number(entry.status) || 0,
      reqBytes: Number(entry.reqBytes) || 0,
      respBytes: Number(entry.respBytes) || 0,
      durationMs: Math.max(0, Number(entry.durationMs) || 0),
    };
    for (const [k, v] of Object.entries(entry)) {
      if (rec[k] !== undefined || v === undefined || v === null || v === '') continue;
      rec[k] = v;
    }
    if (!file) {
      logger?.info?.(`proxy access ${JSON.stringify(rec)}`);
      return;
    }
    queue = queue.then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.appendFile(file, `${JSON.stringify(rec)}\n`, 'utf8');
    }).catch((e) => {
      if (!warned) {
        warned = true;
        logger?.warn?.('proxy access log write failed', (e && e.message) || e);
      }
    });
  }

  return {
    log,
    flush: () => queue,
  };
}

export function extractRequestToken(req) {
  const headers = (req && req.headers) || {};
  const x = String(headers['x-df-token'] || '').trim();
  if (x) return x;
  const auth = String(headers.authorization || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  const cookie = String(headers.cookie || '');
  const cm = cookie.match(/(?:^|;\s*)(?:df_token|token|access_token)=([^;]+)/i);
  if (cm) {
    try { return decodeURIComponent(cm[1].trim()); } catch { return cm[1].trim(); }
  }
  return '';
}

export function userFromRequest(req, auth) {
  if (!auth || typeof auth.verify !== 'function' || !req) return '';
  const token = extractRequestToken(req);
  if (!token) return '';
  try {
    const u = auth.verify(token, { touch: false });
    return u ? String(u.employeeId || u.username || u.id || '') : '';
  } catch {
    return '';
  }
}

export function trackResponseWrites(res) {
  let bytes = 0;
  if (!res || typeof res.write !== 'function' || typeof res.end !== 'function') {
    return { bytes: () => 0 };
  }
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const add = (chunk) => {
    if (chunk === undefined || chunk === null) return;
    if (Buffer.isBuffer(chunk)) bytes += chunk.length;
    else if (typeof chunk === 'string') bytes += Buffer.byteLength(chunk);
    else if (ArrayBuffer.isView(chunk)) bytes += chunk.byteLength;
  };
  res.write = function patchedWrite(chunk, ...rest) {
    add(chunk);
    return origWrite(chunk, ...rest);
  };
  res.end = function patchedEnd(chunk, ...rest) {
    add(chunk);
    return origEnd(chunk, ...rest);
  };
  return { bytes: () => bytes };
}

export function watchAccess({ res, accessLog, start = Date.now(), build = () => ({}) }) {
  if (!accessLog || typeof accessLog.log !== 'function' || !res) return;
  const tracker = trackResponseWrites(res);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    try {
      const extra = build({ status: res.statusCode || 0, respBytes: tracker.bytes(), durationMs: Date.now() - start }) || {};
      accessLog.log(extra);
    } catch { /* never break proxying for logging */ }
  };
  res.once('finish', finish);
  res.once('close', finish);
}
