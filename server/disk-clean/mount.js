import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) { reject(new Error('too large')); req.destroy(); return; }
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

function defaultOverview() {
  const fallback = path.parse(os.homedir()).root.replace(/[\\/]+$/, '');
  const drive = (process.env.SystemDrive || fallback).replace(/[\\/]+$/, '');
  try {
    const s = fs.statfsSync(`${drive}\\`);
    return { drive, home: os.homedir(), total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return { drive, home: os.homedir(), total: 0, free: 0 };
  }
}

// Agent 历史数据清理：OpenCode/nga + Claude Code（claudecode/codeagentcli）。
// 路由：/api/disk-clean/overview、/api/disk-clean/agent/{scan,clean,clean/:job, kill}
export function createAgentCleanupMount({
  platform = process.platform,
  overview = defaultOverview,
  discover,
  scan,
  cleaner,
  killAgents = () => {},
} = {}) {
  const supported = platform === 'win32';

  return async function route(req, res, url) {
    if (!supported) { sendJson(res, 501, { error: 'unsupported_platform' }); return; }
    const seg = url.pathname.replace(/^\/api\/disk-clean\/?/, '').split('/').filter(Boolean);
    const head = seg[0] || '';
    let body = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
    }

    if (head === 'overview' && req.method === 'GET') { sendJson(res, 200, overview()); return; }

    if (head === 'agent') {
      const sub = seg[1] || '';
      if (sub === 'scan' && req.method === 'GET') {
        try {
          const targets = discover();
          sendJson(res, 200, await Promise.resolve(scan({ ...targets, days: url.searchParams.get('days') })));
        } catch (e) {
          sendJson(res, 500, { error: String((e && e.message) || e) });
        }
        return;
      }
      if (sub === 'kill' && req.method === 'POST') {
        try { killAgents(); sendJson(res, 200, { ok: true }); }
        catch (e) { sendJson(res, 500, { error: String((e && e.message) || e) }); }
        return;
      }
      if (sub === 'clean' && seg.length === 2 && req.method === 'POST') {
        const targets = discover();
        const r = cleaner.start({ ...targets, days: body.days, vacuum: body.vacuum !== false });
        if (r.error) { sendJson(res, 400, { error: r.error }); return; }
        sendJson(res, 200, r);
        return;
      }
      if (sub === 'clean' && seg.length === 3 && req.method === 'GET') {
        const st = cleaner.get(seg[2]);
        if (!st) { sendJson(res, 404, { error: 'not_found' }); return; }
        sendJson(res, 200, st);
        return;
      }
      if (sub === 'clean' && seg.length === 4 && seg[3] === 'cancel' && req.method === 'POST') {
        const r = typeof cleaner.stop === 'function' ? cleaner.stop(seg[2]) : { error: 'unsupported' };
        if (r.error) { sendJson(res, r.error === 'not_found' ? 404 : 400, r); return; }
        sendJson(res, 200, r);
        return;
      }
    }

    sendJson(res, 404, { error: 'not_found' });
  };
}
