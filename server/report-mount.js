import fs from 'node:fs';
import path from 'node:path';

// 报表 Markdown 写入静态网站：POST /api/report/static
// body: { siteId, fileName, content } —— 只写进「有 staticDir 的静态网站规则」对应目录。

const MAX_BODY = 2 * 1024 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;

function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > max) { reject(Object.assign(new Error('too-large'), { code: 'too-large' })); req.destroy(); return; }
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

// 文件名清洗：只保留最后一段、仅安全字符、必须 .md；不合法返回空串。
export function sanitizeReportName(input) {
  const raw = String(input || '').trim().replace(/\\/g, '/');
  const base = raw.split('/').pop() || '';
  return SAFE_NAME.test(base) ? base : '';
}

// 解析目标静态网站：必须存在且配置了 staticDir。
export function resolveStaticTarget(store, siteId) {
  if (!store || !siteId) return null;
  let rule;
  try { rule = store.get(String(siteId)); } catch { return null; }
  if (!rule || !String(rule.staticDir || '').trim()) return null;
  return rule;
}

// 写入静态目录：确保目标仍在 staticDir 内（防穿越）。
export function writeReport(staticDir, name, content) {
  const dir = path.resolve(staticDir);
  const target = path.resolve(dir, name);
  const rel = path.relative(dir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw Object.assign(new Error('bad-path'), { code: 'bad-path' });
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

export function createReportMount({ store, logger = console } = {}) {
  async function route(req, res, url) {
    const m = req.method;
    const seg = url.pathname.replace(/^\/api\/report\/?/, '').split('/').filter(Boolean);

    if (m === 'POST' && seg[0] === 'static' && seg.length === 1) {
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      const name = sanitizeReportName(body.fileName);
      if (!name) return sendJson(res, 400, { error: 'bad-name' });
      const content = typeof body.content === 'string' ? body.content : '';
      if (!content.trim()) return sendJson(res, 400, { error: 'empty-content' });
      const rule = resolveStaticTarget(store, body.siteId);
      if (!rule) return sendJson(res, 404, { error: 'no-static-site' });
      try {
        const full = writeReport(rule.staticDir, name, content);
        return sendJson(res, 200, { ok: true, name, path: full });
      } catch (e) {
        logger?.warn?.('report write failed', (e && e.message) || e);
        return sendJson(res, 400, { error: 'write-failed' });
      }
    }

    return sendJson(res, 404, { error: 'not-found' });
  }

  return (req, res, url) => {
    const u = url || new URL(req.url, 'http://localhost');
    route(req, res, u).catch((e) => {
      logger?.warn?.('report mount error', (e && e.message) || e);
      const code = e && e.code === 'too-large' ? 'too-large' : 'bad-request';
      sendJson(res, 400, { error: code });
    });
  };
}
