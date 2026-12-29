import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEmailPlugins, mergeMailMessage, runJsEmail, emailPluginDir } from '../channels/js-email.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-jsemail-'));
}
function writePlugin(root, source, file = 'default.mjs') {
  const dir = path.join(root, 'demo_plugins', 'email');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), source, 'utf8');
}

test('JS邮件：加载 demo_plugins/email 插件并按 priority 排序、支持 match', async () => {
  const root = tmpRoot();
  writePlugin(root, `
export default [
  { name: 'later', priority: 50, async send() { return 'later'; } },
  { name: 'skip', priority: 10, match(ctx) { return ctx.subject === 'keep'; }, async send() { return 'skip'; } },
  { name: 'early', priority: 20, async send(ctx) { return ctx.sendDefault({ subject: 'E:' + ctx.subject }); } },
];
`, 'a.mjs');
  const list = await loadEmailPlugins(root);
  assert.deepEqual(list.map((p) => p.name), ['skip', 'early', 'later']);
  assert.equal(emailPluginDir(root), path.join(root, 'demo_plugins', 'email'));

  const sent = [];
  const r = await runJsEmail({
    root,
    message: { conversationId: 'a@example.com', userId: 'a@example.com', text: '正文', extra: { subject: 'T' }, attachments: [{ path: 'x.pdf' }] },
    config: { provider: 'qq', mailbox: 'bot@qq.com' },
    sendDefault: (payload) => { sent.push(payload); return { ok: true }; },
  });
  assert.equal(r.handled, true);
  assert.equal(r.plugin, 'early');
  assert.equal(r.result.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].conversationId, 'a@example.com');
  assert.equal(sent[0].extra.subject, 'E:T');
  assert.equal(sent[0].text, '正文');
  assert.deepEqual(sent[0].attachments, [{ path: 'x.pdf' }]);

  const r2 = await runJsEmail({
    root,
    message: { conversationId: 'b@example.com', text: 'hi', extra: { subject: 'keep' } },
    sendDefault: () => { throw new Error('should not call'); },
  });
  assert.equal(r2.plugin, 'skip');
  assert.equal(r2.result, 'skip');
});

test('JS邮件：ctx 提供收件人/标题/内容/富文本/配置，sendDefault 支持覆盖字段与保留原值', async () => {
  const root = tmpRoot();
  writePlugin(root, `
export default {
  name: 'rich-mail',
  priority: 1,
  async send(ctx) {
    globalThis.__jsEmailCtx = {
      to: ctx.to, subject: ctx.subject, content: ctx.content, html: ctx.html,
      provider: ctx.provider, mailbox: ctx.config.mailbox,
      to2: ctx.to,
    };
    const r1 = await ctx.sendDefault({ subject: 'Rich: ' + ctx.subject, html: '<h2>Hi</h2>' });
    const r2 = await ctx.sendDefault({ to: 'other@example.com', content: 'changed' });
    return { r1, r2 };
  },
};
`);
  const sent = [];
  const r = await runJsEmail({
    root,
    message: {
      conversationId: 'user@example.com',
      userId: 'user@example.com',
      text: 'plain body',
      extra: { subject: '周报', html: '<p>原富文本</p>', to: 'user@example.com', msgId: 'm1' },
      attachments: [{ path: 'a.png' }],
    },
    config: { provider: 'qq', mailbox: 'bot@qq.com' },
    sendDefault: (payload) => { sent.push(payload); return { ok: true }; },
  });
  assert.equal(r.handled, true);
  assert.deepEqual(globalThis.__jsEmailCtx, {
    to: 'user@example.com',
    subject: '周报',
    content: 'plain body',
    html: '<p>原富文本</p>',
    provider: 'qq',
    mailbox: 'bot@qq.com',
    to2: 'user@example.com',
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].extra.subject, 'Rich: 周报');
  assert.equal(sent[0].extra.html, '<h2>Hi</h2>');
  assert.equal(sent[0].extra.msgId, 'm1');
  assert.equal(sent[0].text, 'plain body');
  assert.deepEqual(sent[0].attachments, [{ path: 'a.png' }]);
  assert.equal(sent[1].conversationId, 'other@example.com');
  assert.equal(sent[1].userId, 'other@example.com');
  assert.equal(sent[1].text, 'changed');
  assert.deepEqual(sent[1].attachments, [{ path: 'a.png' }]);
  delete globalThis.__jsEmailCtx;
});

test('JS邮件：无插件时 handled=false 回落到默认发送；文件更新后自动重新加载', async () => {
  const empty = tmpRoot();
  const none = await runJsEmail({ root: empty, message: { text: 'x' } });
  assert.equal(none.handled, false);

  const root = tmpRoot();
  writePlugin(root, `export default { name: 'v1', priority: 1, async send(ctx) { return ctx.sendDefault({ subject: 'v1' }); } };`);
  const seen1 = [];
  await runJsEmail({ root, message: { text: 'x', extra: { subject: 'a' } }, sendDefault: (p) => seen1.push(p) });
  assert.equal(seen1[0].extra.subject, 'v1');

  writePlugin(root, `export default { name: 'v2-longer', priority: 1, async send(ctx) { return ctx.sendDefault({ subject: 'v2', content: 'updated-content' }); } };`);
  const seen2 = [];
  await runJsEmail({ root, message: { text: 'x', extra: { subject: 'a' } }, sendDefault: (p) => seen2.push(p) });
  assert.equal(seen2[0].extra.subject, 'v2');
  assert.equal(seen2[0].text, 'updated-content');
});

test('JS邮件：demo_plugins/email 内的通道/服务商/公共代码文件不会被当作 JS 邮件插件加载', async () => {
  const list = await loadEmailPlugins(REPO_ROOT);
  assert.ok(list.some((p) => p.name === 'email-default'), '应加载默认 JS 邮件插件 default.mjs');
  assert.ok(list.every((p) => typeof p.send === 'function' && typeof p.start !== 'function'), '通道/服务商/公共文件应被过滤');
  assert.ok(!list.some((p) => p.name === 'email'), '邮件通道模块不应被当作 JS 邮件插件');
});

test('mergeMailMessage 保留未覆盖字段并合并 extra', () => {
  const base = {
    conversationId: 'a@example.com',
    userId: 'a@example.com',
    text: 'body',
    extra: { subject: 'S', html: '<p>x</p>', msgId: 'm1' },
    attachments: [{ path: 'a.txt' }],
  };
  const out = mergeMailMessage(base, { subject: 'S2', html: '', extra: { references: ['<r@x>'] } });
  assert.equal(out.conversationId, 'a@example.com');
  assert.equal(out.text, 'body');
  assert.equal(out.extra.subject, 'S2');
  assert.equal(out.extra.html, undefined);
  assert.equal(out.extra.msgId, 'm1');
  assert.deepEqual(out.extra.references, ['<r@x>']);
  assert.deepEqual(out.attachments, [{ path: 'a.txt' }]);

  const moved = mergeMailMessage(base, { to: 'b@example.com', content: 'new', attachments: [] });
  assert.equal(moved.conversationId, 'b@example.com');
  assert.equal(moved.userId, 'b@example.com');
  assert.equal(moved.text, 'new');
  assert.equal(moved.attachments, undefined);
});
