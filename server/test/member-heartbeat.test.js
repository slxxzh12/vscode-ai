import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemberHeartbeat, randomHeartbeatDelay } from '../collaboration/member-heartbeat.js';
import { COLLAB_HEARTBEAT_MIN_MS, COLLAB_HEARTBEAT_MAX_MS } from '@devflow/shared/collab';

const tick = () => new Promise((r) => setTimeout(r, 0));

test('randomHeartbeatDelay：在 5-10 分钟内随机', () => {
  assert.equal(COLLAB_HEARTBEAT_MIN_MS, 5 * 60 * 1000);
  assert.equal(COLLAB_HEARTBEAT_MAX_MS, 10 * 60 * 1000);
  assert.equal(randomHeartbeatDelay(() => 0), COLLAB_HEARTBEAT_MIN_MS);
  assert.equal(randomHeartbeatDelay(() => 1), COLLAB_HEARTBEAT_MAX_MS);
  const d = randomHeartbeatDelay(() => 0.5);
  assert.ok(d > COLLAB_HEARTBEAT_MIN_MS && d < COLLAB_HEARTBEAT_MAX_MS);
});

test('createMemberHeartbeat：启动立即发一次，之后按随机间隔继续', async () => {
  let calls = 0;
  const delays = [];
  let scheduled = null;
  const hb = createMemberHeartbeat({
    engine: { sendHeartbeats: async () => { calls += 1; return []; } },
    rand: () => 0.25,
    schedule: (cb, ms) => { scheduled = cb; delays.push(ms); return { unref() {} }; },
    cancel: () => {},
  });
  hb.start();
  await tick();
  assert.equal(calls, 1);
  assert.equal(delays.length, 1);
  assert.equal(delays[0], randomHeartbeatDelay(() => 0.25));

  scheduled();
  await tick();
  assert.equal(calls, 2);
  assert.equal(delays.length, 2);
  hb.stop();
  scheduled();
  await tick();
  assert.equal(calls, 2);
});
