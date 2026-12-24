const sendJson = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};
const readBody = (req, limit = 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = []; let total = 0;
  req.on('data', (c) => { total += c.length; if (total > limit) { reject(new Error('body too large')); req.destroy(); return; } chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

export function createChannelsMount({ channels, projects = null, logger = console }) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/channels/config' && req.method === 'GET') {
        return sendJson(res, 200, channels.publicConfig());
      }
      if (p === '/api/channels/config' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await channels.updateConfig(body || {});
        return sendJson(res, 200, out);
      }
      if (p === '/api/channels/status' && req.method === 'GET') {
        return sendJson(res, 200, { status: channels.status(), logs: channels.logs() });
      }
      if (p === '/api/channels/start' && req.method === 'POST') {
        await channels.start();
        return sendJson(res, 200, channels.publicConfig());
      }
      if (p === '/api/channels/stop' && req.method === 'POST') {
        await channels.stop();
        return sendJson(res, 200, channels.publicConfig());
      }
      if (p === '/api/channels/reload' && req.method === 'POST') {
        await channels.reload();
        return sendJson(res, 200, channels.publicConfig());
      }
      if (p === '/api/channels/projects' && req.method === 'GET') {
        const list = projects && typeof projects.listProjects === 'function' ? projects.listProjects() : [];
        return sendJson(res, 200, { projects: list });
      }
      if (p === '/api/channels/logs' && req.method === 'GET') {
        return sendJson(res, 200, { logs: channels.logs() });
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      logger?.error?.('channels http', e);
      return sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
    }
  };
}
