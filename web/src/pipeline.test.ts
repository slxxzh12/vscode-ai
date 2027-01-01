import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadPipelineConfig, savePipelineConfig, retryPipelineUs } from './pipeline';

function ok(data: unknown) { return { ok: true, text: async () => JSON.stringify(data) } as any; }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ autoDev: true, autoMerge: true })));
});

describe('pipeline api', () => {
  it('读取配置', async () => {
    expect(await loadPipelineConfig()).toEqual({ autoDev: true, autoMerge: true });
  });
  it('保存配置', async () => {
    await savePipelineConfig({ autoDev: true });
    expect(fetch).toHaveBeenCalledWith('/api/pipeline/config', expect.objectContaining({ method: 'POST' }));
  });
  it('重试 US', async () => {
    await retryPipelineUs('US000001-2021-A');
    expect(fetch).toHaveBeenCalledWith('/api/pipeline/retry', expect.objectContaining({ method: 'POST' }));
  });

  it('后端热重启时代理返回空体 5xx 会自动重试', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Internal Server Error', text: async () => '' } as any)
      .mockResolvedValueOnce(ok({ autoDev: true, autoMerge: false }));
    vi.stubGlobal('fetch', fetchMock);
    const p = loadPipelineConfig();
    await vi.advanceTimersByTimeAsync(400);
    expect(await p).toEqual({ autoDev: true, autoMerge: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('错误响应优先暴露 message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, statusText: 'Internal Server Error', text: async () => JSON.stringify({ error: 'internal', message: 'boom' }) }) as any));
    await expect(loadPipelineConfig()).rejects.toThrow('boom');
  });
});
