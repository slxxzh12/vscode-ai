import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plugin = require('../../demo_plugins/dingtalk.js');

test('demo_plugins/dingtalk：send 优先用 sessionWebhook 回发消息', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ errcode: 0 }) };
  };
  try {
    await plugin.send({
      conversationId: 'c1', userId: 'u1', text: '你好',
      extra: { sessionWebhook: 'https://example.invalid/webhook', sessionWebhookExpiredTime: Date.now() + 3600000, conversationType: '2' },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://example.invalid/webhook');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.msgtype, 'markdown');
    assert.equal(body.markdown.text, '你好');
    assert.deepEqual(body.at, { atUserIds: ['u1'], isAtAll: false });
  } finally { globalThis.fetch = orig; }
});
