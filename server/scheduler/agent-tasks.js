import { createTaskFromInput } from './task-create.js';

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

// 供运行中的 AI 作业（skill）往任务队列添加任务：仅本机 + 当前运行中作业的 job token。
export function createAgentTasksMount({ store, engine, queue, verifyJobToken = null, verifyChannelToken = null, onChannelTaskCreated = null, isLocal = () => true, operatorOf = () => ({}), logger = console }) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/scheduler/agent/tasks' && req.method === 'POST') {
        if (!isLocal(req)) return sendJson(res, 403, { error: 'local-only' });
        const jobId = String(req.headers?.['x-df-job-id'] || '').trim();
        const token = String(req.headers?.['x-df-job-token'] || '').trim();
        const channelToken = String(req.headers?.['x-df-channel-token'] || '').trim();
        let channelOrigin = null;
        if (channelToken && !jobId && !token) {
          try { channelOrigin = verifyChannelToken ? verifyChannelToken(channelToken) : null; } catch { channelOrigin = null; }
          if (!channelOrigin) return sendJson(res, 403, { error: 'bad-job-token' });
        } else {
          if (!jobId || !token) return sendJson(res, 403, { error: 'job-token-required' });
          let verified = false;
          try { verified = !!(verifyJobToken && verifyJobToken(jobId, token)); } catch { verified = false; }
          if (!verified) return sendJson(res, 403, { error: 'bad-job-token' });
        }
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { error: 'bad-body' });
        const { run, ...input } = body;
        if (input.once === true && (!input.schedule || typeof input.schedule !== 'object')) {
          input.schedule = { mode: 'interval', interval: { every: 365, unit: 'day' } };
        }
        const created = await createTaskFromInput({ store, engine, queue, input, meta: operatorOf(req) });
        if (created.error) return sendJson(res, created.status || 400, { error: created.error });
        const task = {
          ...created.task,
          promptHash: store.promptHashOf ? store.promptHashOf(created.task) : '',
          nextRunAt: engine.nextRunAtOf ? engine.nextRunAtOf(created.task.id) : null,
        };
        if (channelOrigin && typeof onChannelTaskCreated === 'function') {
          try { onChannelTaskCreated(task, channelOrigin, { run: run === true }); } catch { /* ignore */ }
        }
        const out = { task };
        if (run === true) {
          const r = await engine.manualRun(created.task.id);
          if (r && r.error) return sendJson(res, 409, { error: r.error, task });
          out.job = r && r.job;
        }
        return sendJson(res, 200, out);
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      logger.error('scheduler agent tasks', e);
      return sendJson(res, 500, { error: 'internal', message: String(e?.message || e) });
    }
  };
}
