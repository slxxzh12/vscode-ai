import { describe, it, expect, vi, afterEach } from 'vitest';

function fresh() { vi.resetModules(); return import('./useUpdateCheck'); }
function stubStorage() {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {},
  });
}
afterEach(() => vi.unstubAllGlobals());

describe('useUpdateCheck', () => {
  it('openUpdateCheck 弹出检测框并展示最新版本', async () => {
    stubStorage();
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      calls.push(String(u));
      return { ok: true, json: async () => ({ ok: true, current: 'v1', latest: 'v2', hasUpdate: true, url: 'http://releases' }) };
    }));
    const m = await fresh();
    expect(m.checkOpen.value).toBe(false);
    await m.openUpdateCheck();
    expect(calls[0]).toBe('/api/upgrade?refresh=1&manual=1');
    expect(m.checkOpen.value).toBe(true);
    expect(m.checkResult.value?.latest).toBe('v2');
    expect(m.checkErr.value).toBe('');
    m.closeUpdateCheck();
    expect(m.checkOpen.value).toBe(false);
  });

  it('自动检测只在发现新版本时弹出检测框', async () => {
    stubStorage();
    let hasUpdate = false;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, current: 'v1', latest: 'v2', hasUpdate, url: 'http://releases' }),
    })));
    const m = await fresh();
    await m.openUpdateCheck({ onlyIfUpdate: true });
    expect(m.checkOpen.value).toBe(false);
    hasUpdate = true;
    await m.openUpdateCheck({ onlyIfUpdate: true });
    expect(m.checkOpen.value).toBe(true);
    expect(m.checkResult.value?.latest).toBe('v2');
  });

  it('检测失败仍弹出检测框并给出错误', async () => {
    stubStorage();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    const m = await fresh();
    await m.openUpdateCheck();
    expect(m.checkOpen.value).toBe(true);
    expect(m.checkErr.value.length).toBeGreaterThan(0);
  });
});
