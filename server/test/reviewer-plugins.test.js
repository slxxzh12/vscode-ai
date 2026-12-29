import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listReviewComments, normalizeReviewComment } from '../pipeline/reviewer-plugins.js';

test('normalizeReviewComment：字段归一化与缺省 id 生成', () => {
  const a = normalizeReviewComment({ body: 'fix', path: 'src/a.js', new_line: 12, id: 'c1' }, 'https://gitee.com/o/r/pulls/1');
  assert.equal(a.id, 'c1');
  assert.equal(a.comment, 'fix');
  assert.equal(a.file, 'src/a.js');
  assert.equal(a.line, 12);
  assert.equal(a.mergeUrl, 'https://gitee.com/o/r/pulls/1');
  const b = normalizeReviewComment({ comment: 'another', file: 'b.js', line: 3 });
  assert.ok(b.id && b.id.length >= 16);
  assert.equal(normalizeReviewComment({ file: 'no-comment' }), null);
});

test('listReviewComments：按 priority 加载插件并返回归一化意见', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-reviewer-'));
  const dir = path.join(root, 'demo_plugins', 'reviewer');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.mjs'), `export default { name: 'p1', priority: 10, list() { return [{ comment: 'fix this', path: 'src/a.js', new_line: 12, id: 'c1' }, { body: 'second', file: 'b.js', line: 3 }]; } };`);
  fs.writeFileSync(path.join(dir, 'b.mjs'), `export default { name: 'p2', priority: 20, list() { return [{ comment: 'should not win' }]; } };`);
  const r = await listReviewComments({ root, mergeUrl: 'https://gitee.com/o/r/pulls/1', ctx: { provider: 'gitee' } });
  assert.equal(r.plugin, 'p1');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].comment, 'fix this');
  assert.equal(r.items[0].file, 'src/a.js');
  assert.equal(r.items[0].line, 12);
  assert.equal(r.items[0].mergeUrl, 'https://gitee.com/o/r/pulls/1');
  assert.ok(r.items[1].id);
});

test('默认 reviewer 插件：解析 GitHub PR review comments', async () => {
  const mod = await import(new URL('../../demo_plugins/reviewer/default.mjs', import.meta.url));
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => [
        { id: 7, body: 'rename x', path: 'src/x.js', line: 5, user: { login: 'alice' }, created_at: '2026-12-30T00:00:00Z' },
        { id: 8, body: 'reply', path: 'src/x.js', line: 5, in_reply_to_id: 7 },
      ],
    };
  };
  const items = await mod.default.list({
    provider: 'github', host: 'github.com', protocol: 'https:', owner: 'o', repo: 'r', number: '2', token: 't',
    mergeUrl: 'https://github.com/o/r/pull/2', fetch: fakeFetch,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 7);
  assert.equal(items[0].comment, 'rename x');
  assert.equal(items[0].file, 'src/x.js');
  assert.equal(items[0].line, 5);
  assert.equal(items[0].author, 'alice');
  assert.match(calls[0], /api\.github\.com\/repos\/o\/r\/pulls\/2\/comments/);
});

test('默认 reviewer 插件：解析 GitLab discussions（跳过 system 与空内容）', async () => {
  const mod = await import(new URL('../../demo_plugins/reviewer/default.mjs', import.meta.url));
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => [
        { notes: [{ id: 11, system: true, body: 'changed' }, { id: 12, body: 'please fix', position: { new_path: 'a.js', new_line: 9 }, author: { username: 'bob' }, resolved: false }] },
      ],
    };
  };
  const items = await mod.default.list({
    provider: 'gitlab', host: 'gitlab.com', protocol: 'https:', repoPath: 'g/r', number: '3', token: 't',
    mergeUrl: 'https://gitlab.com/g/r/-/merge_requests/3', fetch: fakeFetch,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].comment, 'please fix');
  assert.equal(items[0].file, 'a.js');
  assert.equal(items[0].line, 9);
  assert.equal(items[0].resolved, false);
  assert.match(calls[0], /merge_requests\/3\/discussions/);
});

test('默认 reviewer 插件：解析 Gitee PR comments', async () => {
  const mod = await import(new URL('../../demo_plugins/reviewer/default.mjs', import.meta.url));
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => [{ id: 21, body: '调整命名', path: 'b.js', position: 4, user: { login: 'carol' } }] };
  };
  const items = await mod.default.list({
    provider: 'gitee', host: 'gitee.com', protocol: 'https:', owner: 'o', repo: 'r', number: '5', token: 't',
    mergeUrl: 'https://gitee.com/o/r/pulls/5', fetch: fakeFetch,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].comment, '调整命名');
  assert.equal(items[0].file, 'b.js');
  assert.equal(items[0].line, 4);
  assert.match(calls[0], /\/pulls\/5\/comments/);
});
