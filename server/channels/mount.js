import fs from 'node:fs';
import path from 'node:path';
import { t } from '../i18n.js';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function isLoopback(req) {
  const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  return LOOPBACK.has(ip) || ip.startsWith('127.');
}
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

export function createChannelsMount({ channels, projects = null, root = process.cwd(), logger = console }) {
  const skillRel = '.opencode/skills/void_js_channel/SKILL.md';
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
      if (p === '/api/channels/messages' && req.method === 'GET') {
        const channel = String(url.searchParams.get('channel') || '').trim();
        const limit = Number(url.searchParams.get('limit') || 200) || 200;
        const messages = typeof channels.messages === 'function' ? channels.messages({ channel, limit }) : [];
        return sendJson(res, 200, { messages });
      }
      if (p === '/api/channels/js/skill' && req.method === 'GET') {
        const file = path.resolve(String(root || process.cwd()), skillRel);
        let content = '';
        try { content = fs.readFileSync(file, 'utf8'); } catch { return sendJson(res, 404, { error: 'skill_missing', path: skillRel }); }
        return sendJson(res, 200, { path: skillRel, content });
      }
      if (p === '/api/channels/js/message' && req.method === 'POST') {
        if (!isLoopback(req)) return sendJson(res, 403, { status: 'failed', reply: t('channels.js.local_only') });
        const body = await readBody(req);
        const r = await channels.jsRequest(body || {});
        const out = { status: r?.status === 'ok' ? 'ok' : 'failed', reply: String(r?.reply ?? '') };
        return sendJson(res, 200, out);
      }
      if (p === '/api/channels/js/task' && req.method === 'POST') {
        if (!isLoopback(req)) return sendJson(res, 403, { status: 'failed', reply: t('channels.js.local_only') });
        if (typeof channels.jsTaskCreate !== 'function') return sendJson(res, 501, { status: 'failed', reply: 'unsupported' });
        const body = await readBody(req);
        const r = await channels.jsTaskCreate(body || {});
        const out = { status: r?.status === 'ok' ? 'ok' : 'failed', reply: String(r?.reply ?? '') };
        if (r?.task) out.task = r.task;
        if (r?.job) out.job = r.job;
        return sendJson(res, 200, out);
      }
      if (p === '/api/channels/js/tasks' && req.method === 'GET') {
        if (typeof channels.jsTasksList !== 'function') return sendJson(res, 501, { status: 'failed', tasks: [] });
        const r = await channels.jsTasksList({ limit: Number(url.searchParams.get('limit') || 200) || 200 });
        return sendJson(res, 200, r);
      }
      if (p === '/api/channels/agent/send' && req.method === 'POST') {
        if (!isLoopback(req)) return sendJson(res, 403, { error: 'local-only' });
        const token = String(req.headers?.['x-df-channel-token'] || '').trim();
        if (!token) return sendJson(res, 403, { error: 'channel-token-required' });
        if (typeof channels.agentSend !== 'function') return sendJson(res, 501, { error: 'unsupported' });
        const body = await readBody(req);
        const r = await channels.agentSend({
          token,
          title: body?.title ?? body?.subject ?? '',
          body: body?.body ?? body?.text ?? '',
          attachments: Array.isArray(body?.attachments) ? body.attachments : [],
        });
        if (r && r.error) return sendJson(res, r.status || 400, { error: r.error });
        return sendJson(res, 200, r || { ok: true });
      }
      if (p === '/api/channels/send' && req.method === 'POST') {
        if (!isLoopback(req)) return sendJson(res, 403, { ok: false, error: 'local-only' });
        if (typeof channels.sendMessage !== 'function') return sendJson(res, 501, { ok: false, error: 'unsupported' });
        const body = await readBody(req);
        const r = await channels.sendMessage({
          channel: body?.channel,
          conversationId: body?.conversationId,
          userId: body?.userId,
          text: body?.text,
        });
        if (r && r.error) return sendJson(res, r.status || 400, { ok: false, error: r.error });
        return sendJson(res, 200, r || { ok: true });
      }
      if (p === '/api/channels/auth' && req.method === 'POST') {
        const body = await readBody(req);
        const channel = String(body?.channel || '').trim();
        if (!channel) return sendJson(res, 400, { ok: false, code: 'bad_channel' });
        if (typeof channels.checkChannelAuth !== 'function') return sendJson(res, 501, { ok: false, code: 'unsupported' });
        const config = body?.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
        const out = await channels.checkChannelAuth(channel, config, { launch: body?.launch !== false });
        return sendJson(res, 200, out);
      }
      if (p === '/api/channels/test' && req.method === 'POST') {
        const body = await readBody(req);
        const channel = String(body?.channel || '').trim();
        if (!channel) return sendJson(res, 400, { ok: false, code: 'bad_channel' });
        const config = body?.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
        const out = await channels.testChannel(channel, config);
        return sendJson(res, 200, out);
      }
      if (p === '/api/channels/session/clear' && req.method === 'POST') {
        const body = await readBody(req);
        const channel = String(body?.channel || '').trim();
        const conversationId = String(body?.conversationId || '').trim();
        const agentId = String(body?.agentId || '').trim();
        if (!channel) return sendJson(res, 400, { error: 'channel required' });
        if (!conversationId) return sendJson(res, 400, { error: 'conversationId required' });
        if (typeof channels.clearChannelSession !== 'function') return sendJson(res, 501, { ok: false, error: 'unsupported' });
        const r = channels.clearChannelSession({ channel, conversationId, agentId });
        if (r && r.error) return sendJson(res, r.status || 400, { ok: false, error: r.error });
        return sendJson(res, 200, r || { ok: true });
      }
      if (p === '/api/channels/simulate' && req.method === 'POST') {
        const body = await readBody(req);
        const channel = String(body?.channel || '').trim();
        const text = String(body?.text || '').trim();
        if (!channel) return sendJson(res, 400, { error: 'channel required' });
        if (!text) return sendJson(res, 400, { error: 'text required' });
        const userId = String(body?.userId || `sim-${channel}-user`).trim();
        const conversationId = String(body?.conversationId || `sim-${channel}-conv`).trim();
        const t0 = Date.now();
        const forward = body?.forward !== false;
        const extra = {
          msgId: `sim-${channel}-${t0}-${Math.random().toString(36).slice(2, 8)}`,
          simulated: true,
          ...(channel === 'dingtalk' ? { conversationType: '2' } : {}),
          ...(channel === 'weixin' ? { chatid: conversationId, chattype: 'group' } : {}),
        };
        const r = await channels.simulateIncoming(channel, {
          userId,
          conversationId,
          text,
          extra,
        }, { forward });
        return sendJson(res, 200, {
          ok: true,
          forward: r?.forward !== false,
          replies: Array.isArray(r?.replies) ? r.replies : [],
          sessionId: String(r?.sessionId || ''),
          elapsedMs: Date.now() - t0,
        });
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      logger?.error?.('channels http', e);
      return sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
    }
  };
}
