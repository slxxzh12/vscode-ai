import fs from 'node:fs';
import { createReviewMergeStore } from './store.js';
import { createReviewMergeScanner } from './scan.js';
import { resolveRepoRemote } from './remote.js';

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = '';
  try {
    for await (const chunk of req) raw += chunk;
  } catch { return {}; }
  if (!raw) return {};
  try { const o = JSON.parse(raw); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

function stateSummary(st) {
  const s = st || {};
  return {
    lastScanAt: Number(s.lastScanAt) || 0,
    lastError: String(s.lastError || ''),
    records: Array.isArray(s.records) ? s.records.slice(0, 20) : [],
  };
}

export function createReviewMergeMount({
  dir, store = null, scheduler, appDir = process.cwd(), workflowsDir = '',
  aiWorkflowRoot = '', reviewerRoot = '', logger = console,
  fetchFn = globalThis.fetch, now = Date.now, language = '',
  scan = null,
} = {}) {
  const rmStore = store || createReviewMergeStore({ dir, logger, now });
  const scanner = scan || createReviewMergeScanner({
    store: rmStore, scheduler, appDir, workflowsDir,
    aiWorkflowRoot: aiWorkflowRoot || (dir ? `${dir}/workflows_ai_subtask` : ''),
    reviewerRoot, fetchFn, logger, now, language,
  });

  async function attachMeta(rule) {
    const st = stateSummary(rmStore.readState(rule.id));
    let remote = null;
    let remoteError = '';
    try {
      const rr = await resolveRepoRemote({ repoDir: rule.repoDir });
      if (rr && rr.remote) remote = rr.remote;
      else remoteError = (rr && rr.error) || 'no-origin';
    } catch (e) {
      remoteError = String((e && e.message) || e).slice(0, 200);
    }
    return {
      ...rule,
      remote: remote ? { provider: remote.provider, host: remote.host, owner: remote.owner, repo: remote.repo, repoPath: remote.repoPath } : null,
      remoteError,
      state: st,
    };
  }

  return async function reviewMergeMount(req, res, url) {
    const p = url.pathname.replace(/\/+$/, '');
    try {
      if (p === '/api/review-merge/rules' && req.method === 'GET') {
        const rules = rmStore.listRules();
        const out = [];
        for (const r of rules) out.push(await attachMeta(r));
        return sendJson(res, 200, { rules: out });
      }
      if (p === '/api/review-merge/rules' && req.method === 'POST') {
        const body = await readBody(req);
        if (body?.repoDir !== undefined) {
          const repoDir = String(body.repoDir || '').trim();
          if (!repoDir) return sendJson(res, 400, { error: 'bad-repo-dir' });
          try { if (!fs.statSync(repoDir).isDirectory()) return sendJson(res, 400, { error: 'bad-repo-dir' }); } catch { return sendJson(res, 400, { error: 'bad-repo-dir' }); }
        }
        const r = rmStore.saveRule(body || {});
        if (r.error) return sendJson(res, r.error === 'not-found' ? 404 : 400, { error: r.error });
        return sendJson(res, 200, { ok: true, rule: await attachMeta(r.rule) });
      }
      if (p === '/api/review-merge/rules/remove' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '').trim();
        if (!id) return sendJson(res, 400, { error: 'bad-id' });
        const r = rmStore.removeRule(id);
        if (r.error) return sendJson(res, 404, { error: r.error });
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/review-merge/scan' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '').trim();
        const force = body?.force === true || !!id;
        const r = await scanner.scanAll({ force, id });
        return sendJson(res, 200, r);
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.warn?.('review-merge request failed', (e && e.message) || e);
      return sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e).slice(0, 300) });
    }
  };
}
