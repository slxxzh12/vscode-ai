export function createRemotePipelineMount({ engine, isLocal = () => true, logger = console, fetchFn = fetch, timeoutMs = 2500, cacheMs = 5000 } = {}) {
  let cache = { at: 0, data: null };

  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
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
      out.push({ id: g.id, name: String(g.serverName || g.name || `${host}:${port}`), host, port, token });
    }
    return out;
  }

  function activePipelineOf(d) {
    const raw = Array.isArray(d && d.pipelines) ? d.pipelines : [];
    const pipelines = raw
      .map((p) => ({ id: String((p && p.id) || ''), name: String((p && p.name) || (p && p.id) || '') }))
      .filter((p) => p.id);
    const activeId = String((d && d.activeId) || (pipelines[0] && pipelines[0].id) || '');
    const activeRaw = raw.find((p) => String((p && p.id) || '') === activeId) || raw[0] || null;
    return { pipelines, activeId, activeRaw };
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
      const { pipelines, activeId, activeRaw } = activePipelineOf(await res.json());
      const ready = !!(activeRaw && (String(activeRaw.solutionDir || '').trim() || String(activeRaw.codeDir || '').trim()));
      return { pipelines, activeId, ready };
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
        const servers = await Promise.all(joinedServers().map(async (s) => {
          try {
            const r = await fetchPipelines(s);
            return { id: s.id, name: s.name, host: s.host, port: s.port, pipelines: r.pipelines, activeId: r.activeId, ready: r.ready };
          } catch (e) {
            const prev = prevMap.get(s.id);
            return {
              id: s.id, name: s.name, host: s.host, port: s.port,
              pipelines: (prev && prev.pipelines) || [],
              ready: !!(prev && prev.ready),
              error: String((e && e.message) || e),
            };
          }
        }));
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
