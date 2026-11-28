// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import DocStat from './DocStat.vue';

const RESULT = {
  range: { since: '2026-09-01', until: '2026-09-10' },
  categories: [{ key: 'knowledge', dir: 'D:/kb', ok: true }],
  entries: [{ category: 'knowledge', entry: 'a.md', isVersion: false, date: '2026-09-02T10:00:00', author: 'Ann', email: 'ann@x' }],
  commits: [{ category: 'knowledge', hash: 'h', short: 'h', author: 'Ann', email: 'ann@x', date: '2026-09-02T10:00:00', subject: 'c', files: [] }],
};

afterEach(() => vi.unstubAllGlobals());

describe('DocStat', () => {
  it('查询后渲染概览与按人表', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => RESULT })));
    const w = mountC(DocStat);
    await w.find('.go').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Ann');
    expect(w.findAll('.card').length).toBeGreaterThanOrEqual(2);
  });

  it('未配置目录显示提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ...RESULT, categories: [], entries: [], commits: [] }) })));
    const w = mountC(DocStat);
    await w.find('.go').trigger('click');
    await flushPromises();
    expect(w.text()).toContain(t('docstat.need_config'));
  });

  it('挂载即自动统计（无需点击查询）', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => RESULT }));
    vi.stubGlobal('fetch', f);
    const w = mountC(DocStat);
    await flushPromises();
    expect(f).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('Ann');
  });
});
