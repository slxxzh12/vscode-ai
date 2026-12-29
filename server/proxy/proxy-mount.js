const MAX_BODY = 1 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const STATUS = { 'not-found': 404, 'bad-request': 400, 'port-in-use': 409 };

function sendErr(res, code, e) {
  const c = code && STATUS[code] ? code : 'bad-request';
  const payload = { error: c };
  if (e && e.message && e.message !== c) payload.message = e.message;
  if (e && e.details) payload.details = e.details;
  sendJson(res, STATUS[c] || 400, payload);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function createProxyMount({ store, engine, capture, logger = console, onRulesChanged = () => {}, getSiteInfo = () => null }) {
  async function route(req, res, url) {
    const m = req.method;
    const seg = url.pathname.replace(/^\/api\/nginx\/?/, '').split('/').filter(Boolean);
    const head = seg[0] || '';
    let body = {};
    if (m === 'POST' || m === 'PATCH') {
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
    }

    if (head === 'rules' && seg.length === 1) {
      if (m === 'GET') {
        return sendJson(res, 200, {
          items: store.list(),
          status: engine.status(),
          site: getSiteInfo(),
          defaults: typeof store.portInfo === 'function' ? store.portInfo() : null,
        });
      }
      if (m === 'POST') {
        const item = store.create(body);
        await engine.apply(item);
        await Promise.resolve(onRulesChanged()).catch(() => {});
        return sendJson(res, 200, { ok: true, item });
      }
      if (m === 'PATCH') {
        const item = store.update(String(body.id || ''), body);
        await engine.apply(item);
        await Promise.resolve(onRulesChanged()).catch(() => {});
        return sendJson(res, 200, { ok: true, item });
      }
      if (m === 'DELETE') {
        const id = String(url.searchParams.get('id') || '');
        engine.remove(id);
        const ok = store.remove(id);
        await Promise.resolve(onRulesChanged()).catch(() => {});
        return sendJson(res, 200, { ok });
      }
      return sendJson(res, 405, { error: 'method' });
    }

    if (head === 'rules' && seg[1] === 'start' && m === 'POST') {
      const id = String(url.searchParams.get('id') || '');
      const rule = store.get(id);
      await engine.apply({ ...rule, enabled: true });
      const saved = store.update(id, { enabled: true });
      await Promise.resolve(onRulesChanged()).catch(() => {});
      return sendJson(res, 200, { ok: true, status: engine.status(), item: saved });
    }

    if (head === 'rules' && seg[1] === 'stop' && m === 'POST') {
      const id = String(url.searchParams.get('id') || '');
      store.get(id);
      engine.stop(id);
      const saved = store.update(id, { enabled: false });
      await Promise.resolve(onRulesChanged()).catch(() => {});
      return sendJson(res, 200, { ok: true, status: engine.status(), item: saved });
    }

    if (head === 'export' && seg.length === 1 && m === 'GET') {
      const body = JSON.stringify({ items: store.list() }, null, 2);
      const filename = `nginx-rules-${stamp()}.json`;
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    if (head === 'import' && seg.length === 1 && m === 'POST') {
      const payload = Array.isArray(body) ? body : body?.items;
      if (!Array.isArray(payload)) {
        return sendJson(res, 400, { error: 'bad-request', message: 'items array required' });
      }
      const list = store.replaceAll(payload);
      if (typeof engine.reloadAll === 'function') await engine.reloadAll();
      await Promise.resolve(onRulesChanged()).catch(() => {});
      return sendJson(res, 200, { ok: true, count: list.length, items: list, status: engine.status ? engine.status() : {} });
    }

    if (head === 'log' && m === 'GET') {
      const rule = String(url.searchParams.get('rule') || '');
      return sendJson(res, 200, { items: engine.logs(rule) });
    }

    if (head === 'captures' && seg.length === 1 && m === 'GET') {
      const rule = String(url.searchParams.get('rule') || '');
      const limit = Number(url.searchParams.get('limit')) || 200;
      return sendJson(res, 200, { items: capture.list(rule, { limit }) });
    }

    if (head === 'captures' && seg.length === 1 && m === 'DELETE') {
      const rule = String(url.searchParams.get('rule') || '');
      capture.clear(rule);
      return sendJson(res, 200, { ok: true });
    }

    if (head === 'captures' && seg.length === 3 && m === 'GET') {
      const item = capture.read(seg[1], seg[2]);
      return sendJson(res, 200, { item });
    }

    return sendJson(res, 404, { error: 'not-found' });
  }

  return (req, res, url) => {
    const u = url || new URL(req.url, 'http://localhost');
    if (!u.pathname.startsWith('/api/nginx')) return sendJson(res, 404, { error: 'not-found' });
    route(req, res, u).catch((e) => {
      logger?.warn?.('nginx mount error', (e && e.message) || e);
      sendErr(res, (e && e.code) || 'bad-request', e);
    });
  };
}
