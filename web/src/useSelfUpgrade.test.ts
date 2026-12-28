import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

function stubZh() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === 'devflow-lang' ? 'zh-CN' : null),
    setItem: () => {},
  });
}
function fresh() { vi.resetModules(); return import('./useSelfUpgrade'); }
beforeEach(() => stubZh());
afterEach(() => vi.unstubAllGlobals());

describe('useSelfUpgrade', () => {
  it('upgradeStatusText 按状态输出中英文提示', async () => {
    const { upgradeStatusText } = await fresh();
    expect(upgradeStatusText({ state: 'idle' })).toBe('');
    expect(upgradeStatusText({ state: 'downloading', percent: 42 })).toContain('42%');
    expect(upgradeStatusText({ state: 'extracting' })).toContain('解压');
    expect(upgradeStatusText({ state: 'restarting' })).toContain('重启');
    expect(upgradeStatusText({ state: 'waiting' })).toContain('等待');
    expect(upgradeStatusText({ state: 'error', error: 'boom' })).toContain('boom');
  });

  it('startSelfUpgrade POST /api/upgrade/start 失败时展示服务端错误', async () => {
    const calls: { url: string; init?: any }[] = [];
    const fetchMock = vi.fn(async (url: string, init?: any) => {
      calls.push({ url: String(url), init });
      return {
        ok: false, status: 409,
        json: async () => ({ error: 'not-packaged', message: '仅绿色包支持界面一键升级' }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const { startSelfUpgrade, useSelfUpgrade } = await fresh();
    const ok = await startSelfUpgrade();
    expect(ok).toBe(false);
    expect(calls[0].url).toBe('/api/upgrade/start');
    expect(calls[0].init?.method).toBe('POST');
    expect(useSelfUpgrade().error.value).toContain('仅绿色包');
    expect(useSelfUpgrade().status.value.state).toBe('error');
    expect(useSelfUpgrade().busy.value).toBe(false);
  });

  it('refreshSelfUpgradeStatus 拉取 /api/upgrade/status 并更新状态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, json: async () => ({ state: 'downloading', percent: 30, version: 'v2' }),
    })));
    const { refreshSelfUpgradeStatus, useSelfUpgrade } = await fresh();
    const st = await refreshSelfUpgradeStatus();
    expect(st.state).toBe('downloading');
    expect(useSelfUpgrade().status.value.percent).toBe(30);
  });
});
