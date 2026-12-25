import { describe, it, expect, vi } from 'vitest';
import { randomHeartbeatDelay, startClientHeartbeat, CLIENT_HEARTBEAT_MIN_MS, CLIENT_HEARTBEAT_MAX_MS } from './remoteHeartbeat';

describe('remoteHeartbeat', () => {
  it('randomHeartbeatDelay 落在 3-5 分钟', () => {
    expect(randomHeartbeatDelay(() => 0)).toBe(CLIENT_HEARTBEAT_MIN_MS);
    expect(randomHeartbeatDelay(() => 1)).toBe(CLIENT_HEARTBEAT_MAX_MS);
    expect(randomHeartbeatDelay(() => 0.5)).toBe(240 * 1000);
  });

  it('start 立即发送并按间隔继续，stop 后不再发送', async () => {
    const calls: string[] = [];
    const delays: number[] = [];
    const handles: Array<() => void> = [];
    const fetchFn = vi.fn(async (url: string) => { calls.push(url); return { ok: true }; });
    const hb = startClientHeartbeat({
      fetchFn,
      rand: () => 0.5,
      schedule: (fn, ms) => { delays.push(ms); handles.push(fn); return handles.length; },
      cancel: vi.fn(),
    });
    hb.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['/api/remote/heartbeat']);
    expect(delays).toEqual([240 * 1000]);

    handles.shift()?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.length).toBe(2);
    expect(delays.length).toBe(2);

    hb.stop();
    handles.shift()?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.length).toBe(2);
  });
});
