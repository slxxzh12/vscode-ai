// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

const PIPE = {
  knowledge: { path: 'D:/kb', selected: true },
  solution: { path: 'D:/sol', selected: true },
  rules: { path: 'D:/rules', selected: false },
};

const DIRS_KEY = 'devflow-docstat-dirs';

function mockFetch(result: any, pipe: any = PIPE) {
  const calls: Array<{ url: string; init: any }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
    calls.push({ url: String(url), init });
    if (String(url) === '/api/doc-update') return { ok: true, json: async () => pipe };
    return { ok: true, json: async () => result };
  }));
  return calls;
}

beforeEach(() => { localStorage.removeItem(DIRS_KEY); });
afterEach(() => { vi.unstubAllGlobals(); localStorage.removeItem(DIRS_KEY); });

describe('DocStat', () => {
  it('查询后渲染概览与按人表', async () => {
    mockFetch(RESULT);
    const w = mountC(DocStat);
    await flushPromises();
    await w.find('.go').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Ann');
    expect(w.findAll('.card').length).toBeGreaterThanOrEqual(2);
    const catCard = w.find('.catcard');
    expect(catCard.exists()).toBe(true);
    expect(catCard.text()).toContain(t('docstat.stat.entries'));
    expect(catCard.text()).toContain(t('docstat.stat.commits'));
    expect(catCard.text()).not.toContain(' / ');
    expect(w.find('.linechart').exists()).toBe(true);
  });

  it('未配置目录显示提示', async () => {
    mockFetch({ ...RESULT, categories: [], entries: [], commits: [] }, {});
    const w = mountC(DocStat);
    await flushPromises();
    await w.find('.go').trigger('click');
    await flushPromises();
    expect(w.text()).toContain(t('docstat.need_config'));
  });

  it('挂载即自动统计（无需点击查询）', async () => {
    const calls = mockFetch(RESULT);
    const w = mountC(DocStat);
    await flushPromises();
    expect(calls.filter((c) => c.url === '/api/doc-stats').length).toBe(1);
    expect(w.text()).toContain('Ann');
  });

  it('快捷区间按钮：三个预设存在，点击即回退并重新查询', async () => {
    const calls = mockFetch(RESULT);
    const w = mountC(DocStat);
    await flushPromises();
    const presets = w.findAll('.presets button');
    expect(presets.length).toBe(3);
    const before = calls.filter((c) => c.url === '/api/doc-stats').length;
    await presets[0].trigger('click');
    await flushPromises();
    expect(calls.filter((c) => c.url === '/api/doc-stats').length).toBe(before + 1);
  });

  it('默认从流水线已勾选目录填充（只读），并在统计请求里带上 categories', async () => {
    const calls = mockFetch(RESULT);
    const w = mountC(DocStat);
    await flushPromises();
    const paths = w.findAll('.dirpath');
    expect(paths.length).toBe(2);
    expect(paths[0].text()).toBe('D:/kb');
    expect(paths[1].text()).toBe('D:/sol');
    expect(w.findAll('.dirrow input').length).toBe(0);
    const statsCall = calls.find((c) => c.url === '/api/doc-stats')!;
    const body = JSON.parse(String(statsCall.init.body));
    expect(body.categories).toEqual([
      { key: 'knowledge', dir: 'D:/kb', kind: 'files' },
      { key: 'solution', dir: 'D:/sol', kind: 'version' },
    ]);
  });
});
