import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPeerRequest } from '../remote-gate.js';

test('isPeerRequest 仅匹配 /api/collab/peer、/api/usage/report 与 /api/usage/multimodal 的 POST', () => {
  assert.equal(isPeerRequest('/api/collab/peer', 'POST'), true);
  assert.equal(isPeerRequest('/api/collab/peer', 'GET'), false);
  assert.equal(isPeerRequest('/api/usage/report', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/report', 'GET'), false);
  assert.equal(isPeerRequest('/api/usage/multimodal', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/multimodal', 'GET'), false);
  assert.equal(isPeerRequest('/api/static-upload', 'POST'), true);
  assert.equal(isPeerRequest('/api/static-upload', 'GET'), false);
  assert.equal(isPeerRequest('/api/collab/stats', 'POST'), false);
  assert.equal(isPeerRequest('/api/collab/snapshot', 'POST'), false);
});
