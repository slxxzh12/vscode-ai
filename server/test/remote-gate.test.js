import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPeerRequest, resolveBindHost, hostRestartNeeded, LOOPBACK_HOST, PUBLIC_HOST } from '../remote-gate.js';

test('isPeerRequest：peer 与用量上报/多模态识别的 POST 放行，其余拒绝', () => {
  assert.equal(isPeerRequest('/api/collab/peer', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/report', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/multimodal', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/report', 'GET'), false);
  assert.equal(isPeerRequest('/api/usage/multimodal', 'GET'), false);
  assert.equal(isPeerRequest('/api/static-upload', 'POST'), true);
  assert.equal(isPeerRequest('/api/static-upload', 'GET'), false);
  assert.equal(isPeerRequest('/api/collab/downloads', 'POST'), false);
  assert.equal(isPeerRequest('/api/collab/stats', 'POST'), false);
});

test('resolveBindHost：默认仅本机绑定；master 开启才 0.0.0.0；env 显式配置优先', () => {
  assert.equal(LOOPBACK_HOST, '127.0.0.1');
  assert.equal(PUBLIC_HOST, '0.0.0.0');
  assert.equal(resolveBindHost({ masterOn: false }), '127.0.0.1');
  assert.equal(resolveBindHost({ masterOn: true }), '0.0.0.0');
  assert.equal(resolveBindHost({ masterOn: false, envHost: '0.0.0.0' }), '0.0.0.0');
  assert.equal(resolveBindHost({ masterOn: true, envHost: '192.168.1.9' }), '192.168.1.9');
  assert.equal(resolveBindHost({ masterOn: false, envHost: '   ' }), '127.0.0.1');
});

test('hostRestartNeeded：切换 master 状态与当前绑定不一致时需要重启', () => {
  assert.equal(hostRestartNeeded({ current: '127.0.0.1', masterOn: true }), true);
  assert.equal(hostRestartNeeded({ current: '0.0.0.0', masterOn: true }), false);
  assert.equal(hostRestartNeeded({ current: '0.0.0.0', masterOn: false }), true);
  assert.equal(hostRestartNeeded({ current: '127.0.0.1', masterOn: false }), false);
  assert.equal(hostRestartNeeded({ current: '127.0.0.1', masterOn: true, envHost: '127.0.0.1' }), false);
});
