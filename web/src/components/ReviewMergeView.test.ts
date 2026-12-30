// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import ReviewMergeView from './ReviewMergeView.vue';

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ReviewMergeView', () => {
  it('加载规则列表并显示仓库+分支配置与 Agent 选项', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/agents')) {
        return ok({ default: 'nga', agents: [{ id: 'claude', name: 'claude' }, { id: 'nga', name: 'nga' }] });
      }
      if (u.startsWith('/api/review-merge/rules')) {
        return ok({
          rules: [{
            id: 'rm_1', repoDir: 'D:/code/repo', branch: 'master', enabled: true, pollSec: 60,
            checks: { comments: true, conflict: true, review: true },
            reviewAgent: 'claude', fixAgent: 'nga',
            remote: { provider: 'gitee', host: 'gitee.com', owner: 'o', repo: 'repo', repoPath: 'o/repo' },
            remoteError: '',
            state: { lastScanAt: 0, lastError: '', records: [] },
          }],
        });
      }
      return ok({});
    }));
    const w = mountC(ReviewMergeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.text()).toContain('repo@master');
    expect(w.text()).toContain('gitee · o/repo');
    await w.find('.rmv-item').trigger('click');
    await flushPromises();
    const inputs = w.findAll('input');
    expect(inputs.some((i) => (i.element as HTMLInputElement).value === 'D:/code/repo')).toBe(true);
  });
});
