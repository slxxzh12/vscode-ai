import os from 'node:os';

function localHostSet(engine) {
  const set = new Set(['127.0.0.1', 'localhost', '::1', '::']);
  try {
    if (engine && engine.pub) {
      if (engine.pub.host) set.add(String(engine.pub.host).trim().toLowerCase());
      if (engine.pub.hostname) set.add(String(engine.pub.hostname).trim().toLowerCase());
    }
  } catch { /* ignore */ }
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const ni of list || []) {
        if (ni && ni.address) set.add(String(ni.address).trim().toLowerCase());
      }
    }
  } catch { /* ignore */ }
  return set;
}

export function createRemotePipelineMount({ engine, isLocal = () => true, logger = console, fetchFn = fetch, timeoutMs = 8000, cacheMs = 5000 } = {}) {
  let cache = { at: 0, data: null };

  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  function isSelfServer(server) {
    const selfPort = Number(engine && engine.pub && engine.pub.port) || 0;
    if (!selfPort || Number(server.port) !== selfPort) return false;
    const host = String(server.host || '').trim().toLowerCase();
    return localHostSet(engine).has(host);
  }

  function joinedServers() {
    const out = [];
    const selfId = engine && engine.pub ? engine.pub.machineId : '';
    const groups = (engine && engine.store && engine.store.listGroups) ? engine.store.listGroups() : [];
    for (const g of groups || []) {
      if (!g || !g.hubId || g.hubId === selfId) continue;
      const hub = (g.members || []).find((m) => m && m.machineId === g.hubId);
      const token = (engine.store.getHubToken && engine.store.getHubToken(g.id)) || '';
      const host = String((hub && hub.host) || '').trim();
      const port = Number(hub && hub.port) || 0;
      if (!host || !port || !token) continue;
      if (isSelfServer({ host, port })) continue;
      out.push({ id: g.id, name: String(g.serverName || g.name || `${host}:${port}`), host, port, token });
    }
    return out;
  }

  async function fetchPipelines(server) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetchFn(`http://${server.host}:${server.port}/api/pipeline/pipelines`, {
        headers: { 'X-DF-Token': server.token },
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`http-${res.status}`);
      const d = await res.json();
      const pipelines = (Array.isArray(d && d.pipelines) ? d.pipelines : [])
        .map((p) => ({ id: String((p && p.id) || ''), name: String((p && p.name) || (p && p.id) || '') }))
        .filter((p) => p.id);
      return { pipelines, activeId: String((d && d.activeId) || (pipelines[0] && pipelines[0].id) || '') };
    } finally { clearTimeout(timer); }
  }

  return async function mount(req, res, url) {
    try {
      if (!isLocal(req)) return sendJson(res, 403, { error: 'local-only' });
      const seg = url.pathname.replace(/^\/api\/pipeline\/remote/, '').split('/').filter(Boolean);
      if (req.method === 'GET' && seg[0] === 'servers') {
        const now = Date.now();
        if (cache.data && now - cache.at < cacheMs) return sendJson(res, 200, cache.data);
        const prevMap = new Map(((cache.data && cache.data.servers) || []).map((s) => [s.id, s]));
        const servers = [];
        for (const s of joinedServers()) {
          try {
            const r = await fetchPipelines(s);
            servers.push({ id: s.id, name: s.name, host: s.host, port: s.port, pipelines: r.pipelines, activeId: r.activeId });
          } catch (e) {
            servers.push({
              id: s.id, name: s.name, host: s.host, port: s.port,
              pipelines: (prevMap.get(s.id) && prevMap.get(s.id).pipelines) || [],
              error: String((e && e.message) || e),
            });
          }
        }
        const data = { servers };
        cache = { at: Date.now(), data };
        return sendJson(res, 200, data);
      }
      if (req.method === 'GET' && seg[0] === 'embed') {
        const id = String(url.searchParams.get('server') || '').trim();
        const s = joinedServers().find((x) => x.id === id);
        if (!s) return sendJson(res, 404, { error: 'not-joined' });
        return sendJson(res, 200, {
          url: `http://${s.host}:${s.port}/embed`,
          token: s.token,
          server: { id: s.id, name: s.name, host: s.host, port: s.port },
        });
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.warn?.('remote pipeline mount failed', (e && e.message) || e);
      return sendJson(res, 500, { error: 'internal' });
    }
  };
}
