// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import CodeStats from './CodeStats.vue';

const PIPE_STATE = {
  solutionDir: 'D:/sol',
  revs: {},
  baseline: [],
  items: {
    US000001: {
      status: 'success', attempts: 1, lastJobId: 'j1', branch: 'feat/x', commit: 'abcdef1234567890',
      error: null, lastRunAt: 1700000000000, prUrl: 'https://gitee.com/o/r/pulls/1', mergeStatus: 'opened',
      reviewConflict: true, reviewFixKind: 'conflict', reviewFixAt: 1700000005000, reviewFixJobId: 'j_fix1',
      reviewCheckedAt: 1700000004000,
    },
    US000002: { status: 'running', attempts: 1, lastJobId: 'j2', branch: 'feat/y', commit: null, error: null, lastRunAt: 1700000001000, prUrl: null, mergeStatus: null },
  },
};

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

function mockFetch() {
  const fn = vi.fn(async (url: string, init?: any) => {
    const u = String(url);
    if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '默认', solutionDir: 'D:/sol', codeDir: 'D:/code' }] });
    if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
    if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
    if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
    if (u.startsWith('/api/pipeline/review-monitor') && init?.method === 'POST') {
      return ok({ running: init?.body ? JSON.parse(String(init.body)).enabled : true, pending: 0, lastScanAt: 1700000009000, error: '' });
    }
    if (u.startsWith('/api/pipeline/review-monitor')) return ok({ running: false, pending: 1, lastScanAt: 1700000000000, error: '' });
    if (u.startsWith('/api/pipeline/review-scan') && init?.method === 'POST') return ok({ ok: true, scheduled: 1, pending: 1 });
    if (u.startsWith('/api/pipeline/review-fix') && init?.method === 'POST') return ok({ ok: true, kind: 'review', taskId: 't_fix', jobId: 'j_fix2' });
    if (u.startsWith('/api/doc-update')) return ok({});
    if (u.startsWith('/api/code/prefs')) return ok({});
    if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
    if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
    return ok({});
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('CodeStats Review 意见和代码冲突修复页签', () => {
  it('与代码生成流水线平级的页签在右侧，渲染监控/手动修复/方案状态列表', async () => {
    mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'docs' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const nav = w.findAll('.topnav .topbtn');
    expect(nav[0].text()).toMatch(/代码生成流水线|Code Generation Pipeline/);
    expect(nav[1].text()).toMatch(/Review意见和代码冲突修复|Review Feedback & Conflict Fix/);
    await nav[1].trigger('click');
    expect(w.emitted('update:tab')?.some((e) => e[0] === 'review')).toBe(true);
    w.unmount();

    const w2 = mountC(CodeStats, { props: { tab: 'review' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w2.find('.review-pane .reviewview').exists()).toBe(true);
    expect(w2.find('.pipeline-tabs').exists()).toBe(true);
    expect(w2.find('[data-testid="review-scan-btn"]').exists()).toBe(true);
    const rows = w2.findAll('.el-table__row');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('US000001');
    expect(w2.text()).not.toContain('US000002');
    w2.unmount();
  });

  it('监控开关与立即扫描调用后端接口', async () => {
    const fn = mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'review' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    await w.find('[data-testid="review-monitor-toggle"]').setValue(true);
    await flushPromises();
    const toggleCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/review-monitor') && c[1]?.method === 'POST');
    expect(toggleCall).toBeTruthy();
    expect(JSON.parse(String(toggleCall?.[1]?.body))).toMatchObject({ enabled: true });

    await w.find('[data-testid="review-scan-btn"]').trigger('click');
    await flushPromises();
    const scanCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/review-scan') && c[1]?.method === 'POST');
    expect(scanCall).toBeTruthy();
    expect(w.text()).toMatch(/新增修复 1|1 fix/);
    w.unmount();
  });

  it('手动修复：行内发起修复带 Review 意见调用 review-fix 接口', async () => {
    const fn = mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'review' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const ta = w.find('.manual-comments textarea');
    expect(ta.exists()).toBe(true);
    await ta.setValue('请调整按钮样式');
    await w.find('[data-testid="review-row-fix-US000001"]').trigger('click');
    await flushPromises();

    const fixCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/review-fix') && c[1]?.method === 'POST');
    expect(fixCall).toBeTruthy();
    expect(JSON.parse(String(fixCall?.[1]?.body))).toMatchObject({ us: 'US000001', comments: '请调整按钮样式' });
    expect(w.text()).toMatch(/已创建修复任务|Fix task created/);
    expect(w.text()).toContain('j_fix2');
    w.unmount();
  });

  it('手动修复：Review 意见留空按冲突修复提交空 comments', async () => {
    const fn = mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'review' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    await w.find('[data-testid="review-row-fix-US000001"]').trigger('click');
    await flushPromises();
    const fixCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/review-fix') && c[1]?.method === 'POST');
    expect(fixCall).toBeTruthy();
    expect(JSON.parse(String(fixCall?.[1]?.body))).toMatchObject({ us: 'US000001', comments: '' });
    w.unmount();
  });
});

describe('ReviewMonitorView 复用流水线页签', () => {
  it('点击其他流水线触发切换', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/pipelines')) return ok({
        activeId: 'default',
        pipelines: [
          { id: 'default', name: '默认', solutionDir: 'D:/sol', codeDir: 'D:/code' },
          { id: 'repo_a', name: 'A', solutionDir: 'D:/a', codeDir: 'D:/code_a' },
        ],
      });
      if (u.startsWith('/api/pipeline/state')) return ok({ ...PIPE_STATE, items: {} });
      if (u.startsWith('/api/pipeline/review-monitor')) return ok({ running: false, pending: 0, lastScanAt: 0, error: '' });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/doc-update')) return ok({});
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'review' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const names = w.findAll('.ptab-name');
    expect(names.length).toBe(2);
    await names[1].trigger('click');
    await flushPromises();
    const activeCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/active') && c[1]?.method === 'POST');
    expect(activeCall).toBeTruthy();
    expect(JSON.parse(String(activeCall?.[1]?.body))).toMatchObject({ id: 'repo_a' });
    w.unmount();
  });
});

