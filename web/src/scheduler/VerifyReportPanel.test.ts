// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import { setLocale } from '../i18n';
import VerifyReportPanel from './VerifyReportPanel.vue';

beforeAll(() => { setLocale('zh-CN'); });

const report = {
  us: 'US000001-x',
  branch: 'feature/z',
  commit: 'abcdef1234567',
  base: 'master',
  generatedAt: '2026-11-30T10:00:00',
  changedFiles: ['server/a.js'],
  commands: {
    test: { command: 'npm test', exitCode: 0, timedOut: false, ok: true },
    build: { command: 'npm run build', exitCode: 2, timedOut: false, ok: false },
  },
  acceptance: [
    { id: 'A1', text: '能提取 build', status: 'pass', note: '' },
    { id: 'A2', text: '生成报告', status: 'unknown', note: '' },
  ],
  result: 'fail',
  error: 'build: exit 2',
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('VerifyReportPanel', () => {
  it('加载并展示结论、命令、验收项与改动文件', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => report }) as any));
    const w = mountC(VerifyReportPanel, { props: { jobId: 'j1', us: 'US000001-x' } });
    await flushPromises();
    expect(w.find('.vp-badge').text()).toContain('未通过');
    expect(w.findAll('.vp-table tbody tr').length).toBeGreaterThanOrEqual(2);
    expect(w.text()).toContain('server/a.js');
    expect(w.text()).toContain('build: exit 2');
  });

  it('报告不存在时显示空态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }) as any));
    const w = mountC(VerifyReportPanel, { props: { jobId: 'j1' } });
    await flushPromises();
    expect(w.find('.vp-badge').exists()).toBe(false);
    expect(w.text()).toContain('暂无自验证');
  });
});
