// Reviewer plugin (default): fetch review comments of a merge request and return
// [{ mergeUrl, comment, file, line, id?, author?, createdAt? }].
// ctx fields provided by the pipeline: mergeUrl / provider / host / protocol /
// owner / repo / repoPath / number / token / base / branch / fetch.
// Only tokens from env/ or process env are used; never hardcode credentials.
// To use another review system, copy this file and customize list(ctx) (or add
// another .mjs plugin with an optional match(ctx)); the first plugin returning
// an array wins.

function authJson(fetchFn, url, headers = {}) {
  return fetchFn(url, { headers: { Accept: 'application/json', 'User-Agent': 'devflow', ...headers } });
}

async function readJson(res, code) {
  if (!res || !res.ok) throw Object.assign(new Error(code), { code });
  try { return await res.json(); } catch { throw Object.assign(new Error('bad-json'), { code: 'bad-json' }); }
}

async function listGithub(ctx, fetchFn) {
  const token = String(ctx.token || '').trim();
  const base = ctx.host === 'github.com' ? 'https://api.github.com' : `${ctx.protocol}//${ctx.host}/api/v3`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'devflow' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const repo = `${ctx.owner}/${ctx.repo}`;
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const url = `${base}/repos/${repo}/pulls/${encodeURIComponent(ctx.number)}/comments?per_page=100&page=${page}`;
    const list = await readJson(await authJson(fetchFn, url, headers), 'github-review-comments-failed');
    if (!Array.isArray(list) || !list.length) break;
    for (const c of list) {
      if (c && c.in_reply_to_id) continue;
      const body = String((c && c.body) || '').trim();
      if (!body) continue;
      out.push({
        id: c.id,
        mergeUrl: ctx.mergeUrl,
        comment: body,
        file: String(c.path || ''),
        line: c.line ?? c.original_line ?? null,
        author: String((c.user && c.user.login) || ''),
        createdAt: String(c.created_at || ''),
      });
    }
    if (list.length < 100) break;
  }
  return out;
}

async function listGitlab(ctx, fetchFn) {
  const token = String(ctx.token || '').trim();
  const base = `${ctx.protocol}//${ctx.host}/api/v4`;
  const headers = { Accept: 'application/json' };
  if (token) headers['PRIVATE-TOKEN'] = token;
  const project = encodeURIComponent(String(ctx.repoPath || `${ctx.owner}/${ctx.repo}`));
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const url = `${base}/projects/${project}/merge_requests/${encodeURIComponent(ctx.number)}/discussions?per_page=100&page=${page}`;
    const list = await readJson(await authJson(fetchFn, url, headers), 'gitlab-discussions-failed');
    if (!Array.isArray(list) || !list.length) break;
    for (const d of list) {
      const notes = Array.isArray(d && d.notes) ? d.notes : [];
      for (const n of notes) {
        if (!n || n.system) continue;
        const body = String(n.body || '').trim();
        if (!body) continue;
        const pos = n.position || {};
        out.push({
          id: n.id,
          mergeUrl: ctx.mergeUrl,
          comment: body,
          file: String(pos.new_path || pos.old_path || ''),
          line: pos.new_line ?? pos.old_line ?? null,
          author: String((n.author && n.author.username) || ''),
          createdAt: String(n.created_at || ''),
          ...(typeof n.resolved === 'boolean' ? { resolved: n.resolved } : {}),
        });
      }
    }
    if (list.length < 100) break;
  }
  return out;
}

async function listGitee(ctx, fetchFn) {
  const token = String(ctx.token || '').trim();
  const base = `${ctx.protocol}//${ctx.host}/api/v5`;
  const repo = `${ctx.owner}/${ctx.repo}`;
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const params = [`per_page=100`, `page=${page}`];
    if (token) params.push(`access_token=${encodeURIComponent(token)}`);
    const url = `${base}/repos/${repo}/pulls/${encodeURIComponent(ctx.number)}/comments?${params.join('&')}`;
    const res = await authJson(fetchFn, url, {});
    if (res && res.status === 404) break;
    const list = await readJson(res, 'gitee-pr-comments-failed');
    if (!Array.isArray(list) || !list.length) break;
    for (const c of list) {
      if (!c) continue;
      if (c.in_reply_to_id || c.reply_to_id) continue;
      const body = String(c.body || c.content || c.comment || '').trim();
      if (!body) continue;
      out.push({
        id: c.id,
        mergeUrl: ctx.mergeUrl,
        comment: body,
        file: String(c.path || c.file || ''),
        line: c.line ?? c.position ?? c.original_line ?? null,
        author: String((c.user && (c.user.login || c.user.name)) || c.author || ''),
        createdAt: String(c.created_at || ''),
      });
    }
    if (list.length < 100) break;
  }
  return out;
}

export default {
  name: 'reviewer-default',
  priority: 100,

  async list(ctx) {
    const fetchFn = typeof ctx.fetch === 'function' ? ctx.fetch : globalThis.fetch;
    if (typeof fetchFn !== 'function') return [];
    const provider = String(ctx.provider || '').toLowerCase();
    if (provider === 'github') return listGithub(ctx, fetchFn);
    if (provider === 'gitlab') return listGitlab(ctx, fetchFn);
    if (provider === 'gitee') return listGitee(ctx, fetchFn);
    return [];
  },
};
