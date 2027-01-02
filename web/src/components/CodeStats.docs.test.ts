// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus, { ElMessageBox } from 'element-plus';
import { mountC } from '../test-utils';
import CodeStats from './CodeStats.vue';
import EmbedPipeline from '../EmbedPipeline.vue';
import AutoCommitTasks from './AutoCommitTasks.vue';
import { pendingSchedulerOpen, clearSchedulerOpen, requestSchedulerOpen } from '../scheduler/schedulerIntent';

const PIPE_STATE = {
  solutionDir: 'D:/sol',
  revs: {},
  baseline: [],
  items: {
    US000001: { status: 'success', attempts: 1, lastJobId: 'j1', branch: 'feat/x', commit: 'abcdef1234567890', error: null, lastRunAt: 1700000000000, prUrl: null, mergeStatus: null },
    US000002: { status: 'running', attempts: 1, lastJobId: 'j2', branch: 'feat/y', commit: null, error: null, lastRunAt: 1700000001000, prUrl: null, mergeStatus: null },
  },
};

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

function mockFetch() {
  const fn = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
    if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
    if (u.startsWith('/api/pipeline/prompt')) return ok({ template: 'T', isDefault: true });
    if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
    if (u.startsWith('/api/code/prefs')) return ok({});
    if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
    if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
    if (u.startsWith('/api/doc-update')) return ok({});
    return ok({});
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('CodeStats 代码生成流水线', () => {
  it('docs 页签在右侧栏渲染自动提交任务，底部不再有旧列表', async () => {
    mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises();
    await flushPromises();

    const aside = w.find('.docaside');
    expect(aside.exists()).toBe(true);
    expect(w.find('.docmain').exists()).toBe(true);
    expect(aside.findComponent(AutoCommitTasks).exists()).toBe(true);

    const list = aside.find('[data-testid="auto-task-list"]');
    expect(list.exists()).toBe(true);
    expect(list.text()).toContain('US000001');
    expect(list.text()).toContain('US000002');
    expect(list.find('.at-status.st-running').exists()).toBe(true);

    expect(w.find('.autotasks').exists()).toBe(false);

    w.unmount();
  });

  it('每个流水线页签都能单独删除（含默认仓）', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/pipelines/remove')) return ok({ ok: true, activeId: 'default' });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({
        activeId: 'default',
        pipelines: [
          { id: 'default', name: '默认', solutionDir: 'D:/sol', codeDir: '' },
          { id: 'repo_a', name: 'A', solutionDir: 'D:/a', codeDir: '' },
        ],
      });
      if (u.startsWith('/api/pipeline/state')) return ok({ solutionDir: 'D:/sol', revs: {}, baseline: [], items: {} });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);

    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises();
    await flushPromises();

    const xs = w.findAll('.ptab-x');
    expect(xs.length).toBe(2);

    await xs[1].trigger('click');
    await flushPromises();
    expect(confirm).toHaveBeenCalledTimes(1);
    const call = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/pipelines/remove'));
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ id: 'repo_a' });

    w.unmount();
  });

  it('文档仓根目录选中 docs 结尾自动提升到上一级，点初始化自动用默认路径补齐并初始化', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
      if (u.startsWith('/api/pipeline/defaults')) {
        return ok({
          root: 'D:/repo', docsDir: 'docs',
          paths: {
            base: 'D:/repo', code: 'D:/repo/code',
            knowledge: 'D:/repo/docs/knowledge', solution: 'D:/repo/docs/version',
            verify: 'D:/repo/docs/verify',
            workflow: 'D:/repo/docs/learn', experience: 'D:/repo/docs/memory',
            skills: 'D:/repo/.opencode/skills', rules: 'D:/repo/.opencode/rules',
          },
          created: ['D:/repo/docs/knowledge'],
          detected: {},
        });
      }
      if (u.startsWith('/api/pipeline/init/status')) {
        if (u.includes('base=D%3A%2Fold')) return ok({});
        return ok({
          jobId: 'j_init', status: 1,
          result: {
            ok: true, base: 'D:/repo',
            phases: [
              { id: 'readme', status: 'done', source: 'agent', urls: ['https://github.com/o/r.git'] },
              { id: 'clone', status: 'done', codeDir: 'D:/repo/code', repos: [{ name: 'r', action: 'cloned' }] },
              { id: 'init', status: 'done', createdDirs: 7, created: 5, skipped: 0, rules: { copied: 0 } },
              { id: 'generate', status: 'done' },
            ],
            warnings: [], errors: [],
            workflowPath: 'D:/repo/workflows/init',
            agentSessionId: 'ses_init_agent', agentId: 'opencode',
          },
        });
      }
      if (u.startsWith('/api/pipeline/init')) return ok({ ok: true, jobId: 'j_init', deduped: false });
      if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/old', selected: true } });
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const onOpenSession = vi.fn();
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true, onOpenSession } as any, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const inputs = w.findAll('.docinput');
    const baseInput = inputs.find((i) => (i.element as HTMLInputElement).value === 'D:/old');
    expect(baseInput).toBeTruthy();
    await baseInput!.setValue('D:/repo/docs');
    await baseInput!.trigger('change');
    await flushPromises();
    await flushPromises();
    expect((baseInput!.element as HTMLInputElement).value).toBe('D:/repo');
    expect(fn.mock.calls.some((c) => String(c[0]).startsWith('/api/pipeline/defaults'))).toBe(false);
    expect(document.body.querySelector('.base-choice')).toBeFalsy();
    const findInitPost = () => fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/init') && !String(c[0]).includes('status') && c[1]?.method === 'POST');
    const findInitBtn = () => w.findAll('.bigbtn').find((b) => b.text().includes('Initialize'));
    const initBtn = findInitBtn();
    expect(initBtn).toBeTruthy();
    await initBtn!.trigger('click');
    for (let i = 0; i < 8; i++) await flushPromises();
    expect(document.body.querySelector('.init-choice-ai')).toBeFalsy();
    expect(confirm).not.toHaveBeenCalled();
    const call = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/defaults'));
    expect(String(call?.[0])).toContain('root=D%3A%2Frepo');
    expect(String(call?.[0])).toContain('create=1');
    const values = w.findAll('.docinput').map((i) => (i.element as HTMLInputElement).value);
    expect(values).toContain('D:/repo/docs/knowledge');
    expect(values).toContain('D:/repo/docs/version');
    expect(values).toContain('D:/repo/docs/verify');
    expect(values).toContain('D:/repo/docs/learn');
    expect(values).toContain('D:/repo/docs/memory');
    expect(values).toContain('D:/repo/.opencode/skills');
    expect(values).toContain('D:/repo/code');
    const initCall = findInitPost();
    expect(initCall).toBeTruthy();
    expect(JSON.parse(String(initCall?.[1]?.body))).toMatchObject({ base: 'D:/repo' });
    await flushPromises();
    await flushPromises();
    expect(w.find('.initprogress').exists()).toBe(true);
    expect(w.find('.initprogress').text()).toContain('Initialization progress');
    await flushPromises();
    const enterBtn = document.body.querySelector('.init-agent-enter') as HTMLButtonElement;
    expect(enterBtn).toBeTruthy();
    expect(document.body.textContent).toContain('ses_init_agent');
    enterBtn.click();
    expect(onOpenSession).toHaveBeenCalledWith('ses_init_agent', 'opencode', 'D:/repo/workflows/init');
    w.unmount();
  });

  it('已初始化目录（存在 void.done）再次点击初始化直接自动执行更新流程', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
      if (u.startsWith('/api/pipeline/init/done')) return ok({ done: true });
      if (u.startsWith('/api/pipeline/init/status')) {
        return ok({
          jobId: 'j_init', taskId: 'wpi_init', status: 1,
          result: { ok: true, base: 'D:/repo', phases: [], warnings: [], errors: [] },
        });
      }
      if (u === '/api/pipeline/init' && init?.method === 'POST') {
        return ok({ ok: true, jobId: 'j_init', taskId: 'wpi_init', deduped: false });
      }
      if (u.startsWith('/api/doc-update')) {
        return ok({
          base: { path: 'D:/repo', selected: true },
          knowledge: { path: 'D:/repo/docs/knowledge', selected: true },
        });
      }
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const initBtn = w.findAll('.bigbtn').find((b) => b.text().includes('Initialize'));
    expect(initBtn).toBeTruthy();
    await initBtn!.trigger('click');
    await flushPromises();
    expect(document.body.querySelector('.init-choice-ai')).toBeFalsy();
    expect(confirm).not.toHaveBeenCalled();
    for (let i = 0; i < 8; i++) await flushPromises();
    const initPost = fn.mock.calls.find((c) => String(c[0]) === '/api/pipeline/init' && c[1]?.method === 'POST');
    expect(initPost).toBeTruthy();
    expect(JSON.parse(String(initPost?.[1]?.body))).toMatchObject({ base: 'D:/repo' });
    w.unmount();
  });

  it('刷新后按 base 恢复初始化进度，并可点击跳转到任务队列作业', async () => {
    clearSchedulerOpen();
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '默认', solutionDir: 'D:/repo/docs/version', codeDir: 'D:/repo/code' }] });
      if (u.startsWith('/api/pipeline/init/status')) {
        return ok({
          jobId: 'j_init', taskId: 'wpi_x', status: 1,
          result: {
            ok: true, base: 'D:/repo',
            phases: [
              { id: 'readme', status: 'done', source: 'agent', urls: ['https://github.com/o/r.git'] },
              { id: 'clone', status: 'done', codeDir: 'D:/repo/code', repos: [{ name: 'r', action: 'cloned' }] },
              { id: 'init', status: 'done', createdDirs: 7, rules: { copied: 0 } },
              { id: 'generate', status: 'done' },
            ],
            warnings: [], errors: [],
          },
        });
      }
      if (u.startsWith('/api/pipeline/init')) return ok({ ok: true, jobId: 'j_new', deduped: false });
      if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/repo', selected: true } });
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const statusCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/init/status'));
    expect(statusCall).toBeTruthy();
    expect(String(statusCall?.[0])).toContain('base=D%3A%2Frepo');
    const initPost = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/init') && !String(c[0]).includes('status') && c[1]?.method === 'POST');
    expect(initPost).toBeFalsy();
    expect(w.find('.initprogress').exists()).toBe(true);
    const link = w.find('.initprogress-link');
    expect(link.exists()).toBe(true);
    await link.trigger('click');
    expect(pendingSchedulerOpen.value).toEqual({ taskId: 'wpi_x', jobId: 'j_init', selectOnly: true });
    clearSchedulerOpen();
    w.unmount();
  });

  it('选择目录后流水线自动按目录名改名，手动改名后不再被自动覆盖', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/pipelines/update')) {
        const body = JSON.parse(String(init?.body || '{}'));
        return ok({
          ok: true,
          pipeline: {
            id: 'default', name: body.name ?? '默认', nameCustom: body.nameCustom === true,
            solutionDir: body.solutionDir ?? 'D:/repo/docs/version', codeDir: body.codeDir ?? 'D:/repo/code',
          },
          activeId: 'default',
          pipelines: [{ id: 'default', name: body.name ?? '默认', nameCustom: body.nameCustom === true, solutionDir: 'D:/repo/docs/version', codeDir: 'D:/repo/code' }],
        });
      }
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '默认', solutionDir: '', codeDir: '' }] });
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/defaults')) {
        return ok({
          root: 'D:/repo', docsDir: 'docs',
          paths: { base: 'D:/repo', code: 'D:/repo/code', solution: 'D:/repo/docs/version' },
          detected: {},
        });
      }
      if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/repo', selected: true } });
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises();
    await flushPromises();
    const baseInput = w.findAll('.docinput').find((i) => (i.element as HTMLInputElement).value === 'D:/repo');
    expect(baseInput).toBeTruthy();
    await baseInput!.setValue('D:/repo');
    await baseInput!.trigger('change');
    await flushPromises();
    await flushPromises();
    const autoCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/pipelines/update')
      && JSON.parse(String(c[1]?.body || '{}')).nameCustom === false);
    expect(autoCall).toBeTruthy();
    expect(JSON.parse(String(autoCall?.[1]?.body)).name).toBe('repo');
    expect(w.find('.ptab-name').text()).toBe('repo');

    await w.find('.ptab-name').trigger('dblclick');
    const edit = w.find('.ptab-edit');
    expect(edit.exists()).toBe(true);
    await edit.setValue('自定义流水线');
    await edit.trigger('keydown.enter');
    await flushPromises();
    const renameCall = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/pipelines/update')
      && JSON.parse(String(c[1]?.body || '{}')).nameCustom === true);
    expect(renameCall).toBeTruthy();
    expect(JSON.parse(String(renameCall?.[1]?.body))).toMatchObject({ name: '自定义流水线', nameCustom: true });
    expect(w.find('.ptab-name').text()).toBe('自定义流水线');

    const before = fn.mock.calls.length;
    await baseInput!.setValue('D:/other');
    await baseInput!.trigger('change');
    await flushPromises();
    await flushPromises();
    const renamedAgain = fn.mock.calls.slice(before).filter((c) => String(c[0]).startsWith('/api/pipeline/pipelines/update')
      && JSON.parse(String(c[1]?.body || '{}')).nameCustom === false);
    expect(renamedAgain.length).toBe(0);
    w.unmount();
  });

  it('检测开始时间为空时自动填入方案仓最新文档时间（文本），可手动修改', async () => {
    const latestMs = new Date(2026, 11, 28, 15, 30, 0).getTime();
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return ok({ autoDev: true, autoMerge: true, baseBranch: 'master', gitProvider: 'auto', detectStartDate: body.detectStartDate ?? '', gateCheck: false });
      }
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '默认', solutionDir: 'D:/repo/docs/version', codeDir: '' }] });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/solution-latest')) return ok({ ok: true, dir: 'D:/repo/docs/version', latestAt: latestMs, source: 'git' });
      if (u.startsWith('/api/pipeline/defaults')) return ok({ root: 'D:/repo', docsDir: 'docs', paths: {}, detected: {} });
      if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/repo', selected: true }, solution: { path: 'D:/repo/docs/version', selected: true } });
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    const input = w.find('.detect-start-input');
    expect(input.exists()).toBe(true);
    expect(input.attributes('type')).toBe('text');
    expect((input.element as HTMLInputElement).value).toBe('2026-12-28 15:30:00');
    const post = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/config') && c[1]?.method === 'POST');
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ detectStartDate: '2026-12-28 15:30:00' });
    await input.setValue('20261229');
    await input.trigger('change');
    await flushPromises();
    expect(fn.mock.calls.some((c) => String(c[0]).startsWith('/api/pipeline/config') && JSON.parse(String(c[1]?.body || '{}')).detectStartDate === '20261229')).toBe(true);
    w.unmount();
  });

  it('检测开始时间文本输入回显并修改即保存', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return ok({ autoDev: true, autoMerge: true, baseBranch: 'master', gitProvider: 'auto', detectStartDate: body.detectStartDate ?? '2026-12-16', gateCheck: false });
      }
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '默认', solutionDir: 'D:/sol', codeDir: '' }] });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises();
    await flushPromises();
    const input = w.find('.detect-start-input');
    expect(input.exists()).toBe(true);
    expect((input.element as HTMLInputElement).value).toBe('2026-12-16');
    await input.setValue('2026-12-01');
    await input.trigger('change');
    await flushPromises();
    const call = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/config') && c[1]?.method === 'POST');
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ detectStartDate: '2026-12-01' });
    w.unmount();
  });

  it('定时任务作为「代码统计」的顶级页签，与代码生成流水线平级，查看任务会自动切到该页签', async () => {
    mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.scheduler-pane').exists()).toBe(false);
    const nav = w.findAll('.topnav .topbtn');
    expect(nav[0].text()).toMatch(/代码生成流水线|Code Generation Pipeline/);
    expect(nav[1].text()).toMatch(/定时任务|Scheduler/);
    expect(nav.length).toBe(5);
    await nav[1].trigger('click');
    expect(w.emitted('update:tab')?.some((e) => e[0] === 'scheduler')).toBe(true);
    w.unmount();

    clearSchedulerOpen();
    requestSchedulerOpen({ taskId: 't1', jobId: 'j1' });
    const w2 = mountC(CodeStats, { props: { tab: 'scheduler' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w2.find('.scheduler-pane .sched').exists()).toBe(true);
    expect(pendingSchedulerOpen.value).toBeNull();
    w2.unmount();
    clearSchedulerOpen();
  });

  it('本地代码统计目录默认取当前工作目录，可修改但不保存', async () => {
    mockFetch();
    try { localStorage.clear(); } catch { /* ignore */ }
    const w = mountC(CodeStats, { props: { tab: 'code', projectRoot: 'D:/work' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const dirInputs = () => w.findAll('.dinput');
    expect(dirInputs().length).toBe(1);
    expect((dirInputs()[0].element as HTMLInputElement).value).toBe('D:/work');
    await dirInputs()[0].setValue('D:/custom');
    await flushPromises();
    const keys = Object.keys(localStorage);
    expect(keys.some((k) => k.startsWith('devflow-codestat-dirs'))).toBe(false);

    const addBtn = w.findAll('button').find((b) => b.text().includes('Add directory') || b.text().includes('添加目录'));
    expect(addBtn).toBeTruthy();
    await addBtn!.trigger('click');
    await flushPromises();
    const dlgInput = w.find('.dlg input');
    expect(dlgInput.exists()).toBe(true);
    expect((dlgInput.element as HTMLInputElement).value).toBe('D:/work');
    w.unmount();
  });

  it('手机编程页签排在代码生成流水线、定时任务之后，切换后渲染 ChannelsView', async () => {
    mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    const nav = w.findAll('.topnav .topbtn');
    expect(nav[0].text()).toMatch(/代码生成流水线|Code Generation Pipeline/);
    expect(nav[1].text()).toMatch(/定时任务|Scheduler/);
    expect(nav[2].text()).toMatch(/手机编程|Mobile Coding/);
    await nav[2].trigger('click');
    expect(w.emitted('update:tab')?.some((e) => e[0] === 'channels')).toBe(true);
    w.unmount();

    const w2 = mountC(CodeStats, { props: { tab: 'channels' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w2.find('.channels-pane .channels-view').exists()).toBe(true);
    w2.unmount();
  });
});

describe('CodeStats AI 识别目录', () => {
  it('已设置文档目录时初始化按钮显示为初始化或者更新知识库', async () => {
    const fn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
      if (u.startsWith('/api/pipeline/init/status')) return ok({});
      if (u.startsWith('/api/pipeline/defaults')) return ok({ root: 'D:/repo', docsDir: 'docs', paths: {}, detected: {} });
      if (u.startsWith('/api/doc-update')) {
        return ok({
          base: { path: 'D:/repo', selected: true },
          knowledge: { path: 'D:/repo/docs/knowledge', selected: true },
          solution: { path: '', selected: false },
          workflow: { path: '', selected: false },
          experience: { path: '', selected: false },
          skills: { path: '', selected: false },
          rules: { path: '', selected: false },
          code: { path: '', selected: false },
        });
      }
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const initBtn = w.findAll('.bigbtn').find((b) => b.text().match(/Initialize|初始化/));
    expect(initBtn).toBeTruthy();
    expect(initBtn!.text()).toMatch(/Initialize or update knowledge base|初始化或者更新知识库/);
    w.unmount();
  });

  it('上次扫描未完成时进入页面：禁止再次点击并展示上次扫描进度', async () => {
    let detectPosts = 0;
    let jobPolls = 0;
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/doc-update')) {
        return ok({
          base: { path: 'D:/repo', selected: true },
          knowledge: { path: 'D:/repo/docs/knowledge', selected: true },
        });
      }
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
      if (u.startsWith('/api/pipeline/init/status')) return ok({});
      if (u.startsWith('/api/pipeline/doc-analyze/status')) {
        if (u.includes('mode=apply')) return ok({});
        if (u.includes('jobId=j_ai')) {
          jobPolls += 1;
          if (jobPolls >= 2) return ok({ jobId: 'j_ai', taskId: 'ds_doc', status: 1, result: { ok: false, error: 'agent-failed' } });
        }
        return ok({ jobId: 'j_ai', taskId: 'ds_doc', status: 3, lastUpdateTime: Date.now(), result: {} });
      }
      if (u.startsWith('/api/pipeline/doc-analyze') && init?.method === 'POST') {
        detectPosts += 1;
        return ok({ ok: true, jobId: 'j_new', taskId: 'ds_new', deduped: false });
      }
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const initBtn = w.find('.docbigbtns .bigbtn');
    expect(initBtn.exists()).toBe(true);
    expect(initBtn.attributes('disabled')).toBeDefined();
    const text = (w.text() || '') + (document.body.textContent || '');
    expect(text).toMatch(/上次扫描未完成|Previous scan/);
    expect(text).toMatch(/扫描中|Scanning/);
    await initBtn.trigger('click');
    await flushPromises();
    expect(detectPosts).toBe(0);
    await new Promise((r) => setTimeout(r, 500));
    await flushPromises();
    w.unmount();
  });

  it('初始化直接调用 AI 识别→自动应用目录并下载代码→初始化→自动梳理并更新文档', async () => {
    const docPosts: any[] = [];
    const applyPosts: any[] = [];
    const watchPosts: any[] = [];
    const detectCalls: string[] = [];
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/doc-update') && init?.method === 'POST') { docPosts.push(JSON.parse(String(init.body))); return ok({}); }
      if (u.startsWith('/api/doc-update')) {
        return ok({
          base: { path: 'D:/repo', selected: true },
          knowledge: { path: 'D:/repo/docs/legacy', selected: true },
          solution: { path: '', selected: false },
          workflow: { path: '', selected: false },
          experience: { path: '', selected: false },
          skills: { path: '', selected: false },
          rules: { path: '', selected: false },
          code: { path: '', selected: false },
        });
      }
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch') && init?.method === 'POST') { watchPosts.push(JSON.parse(String(init.body))); return ok({ running: true, pending: 0, lastScanAt: 0, config: { autoDev: true, autoMerge: false } }); }
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/init/status')) {
        if (u.includes('jobId=j_init')) {
          return ok({ jobId: 'j_init', taskId: 'wpi_init', status: 1, result: {
            ok: true, base: 'D:/repo',
            phases: [
              { id: 'readme', status: 'done', source: 'manual', urls: ['https://example.com/a/repo.git'] },
              { id: 'clone', status: 'done', codeDir: 'D:/repo/code', repos: [{ name: 'repo', action: 'exists' }] },
              { id: 'init', status: 'done', createdDirs: 0, rules: { copied: 0 } },
              { id: 'generate', status: 'skipped', reason: 'no-code' },
            ],
            warnings: [], errors: [],
          } });
        }
        return ok({});
      }
      if (u === '/api/pipeline/init' && init?.method === 'POST') {
        return ok({ ok: true, jobId: 'j_init', taskId: 'wpi_init', deduped: false });
      }
      if (u.startsWith('/api/pipeline/doc-analyze/apply') && init?.method === 'POST') {
        applyPosts.push(JSON.parse(String(init.body)));
        return ok({ ok: true, jobId: 'j_apply', taskId: 'ds_apply', deduped: false });
      }
      if (u.startsWith('/api/pipeline/doc-analyze/status')) {
        detectCalls.push(u);
        if (u.includes('j_audit_write')) {
          return ok({ jobId: 'j_audit_write', taskId: 'ds_auditw', status: 1, result: { ok: true, base: 'D:/repo', updatedFiles: ['D:/repo/docs/knowledge/代码工具与复用规范.md'], agentSessionId: 'ses_write' } });
        }
        if (u.includes('j_audit')) {
          return ok({ jobId: 'j_audit', taskId: 'ds_audita', status: 1, result: { ok: true, base: 'D:/repo', codePath: 'D:/repo/code', agentSessionId: 'ses_audit', agentId: 'opencode', report: { summary: 'docs check', docsIssues: [{ doc: 'docs/knowledge/a.md', issue: 'stale', suggestion: 'update' }], utils: [{ path: 'src/utils', purpose: 'helpers' }], reuseGuidelines: ['prefer utils'], proposedChanges: [{ file: 'docs/knowledge/代码工具与复用规范.md', reason: 'record utils' }] } } });
        }
        if (u.includes('j_apply')) {
          return ok({ jobId: 'j_apply', taskId: 'ds_apply', status: 1, result: { ok: true, base: 'D:/repo', codePath: 'D:/repo/code', repos: [{ url: 'https://example.com/a/repo.git', name: 'repo', branch: 'main', path: 'D:/repo/code/repo', action: 'cloned' }], errors: [] } });
        }
        return ok({ jobId: 'j_ai', taskId: 'ds_doc', status: 1, result: {
          ok: true, base: 'D:/repo', codePath: 'D:/repo/code',
          slots: { code: 'D:/repo/code', knowledge: 'D:/repo/docs/knowledge', solution: 'D:/repo/docs/version', workflow: '', experience: '', skills: '', rules: '' },
          sources: { code: 'default', knowledge: 'ai', solution: 'default' },
          repos: [{ url: 'https://example.com/a/repo.git', branch: 'main', name: 'repo', targetDir: 'D:/repo/code/repo', localPath: null, exists: false }],
          errors: [],
        } });
      }
      if (u === '/api/pipeline/scan' && init?.method === 'POST') {
        return ok({ ok: true, targets: ['US000001-20261217-方案'], enqueued: [] });
      }
      if (u.startsWith('/api/pipeline/doc-analyze/audit/apply') && init?.method === 'POST') {
        return ok({ ok: true, jobId: 'j_audit_write', taskId: 'ds_auditw', deduped: false });
      }
      if (u.startsWith('/api/pipeline/doc-analyze/audit') && init?.method === 'POST') {
        return ok({ ok: true, jobId: 'j_audit', taskId: 'ds_audita', deduped: false });
      }
      if (u.startsWith('/api/pipeline/doc-analyze') && init?.method === 'POST') {
        return ok({ ok: true, jobId: 'j_ai', taskId: 'ds_doc', deduped: false });
      }
      return ok({});
    });
    vi.stubGlobal('fetch', fn);

    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const initBtn = w.findAll('.bigbtn').find((b) => b.text().includes('Initialize'));
    expect(initBtn).toBeTruthy();
    await initBtn!.trigger('click');
    for (let i = 0; i < 16; i++) await flushPromises();

    expect(document.body.querySelector('.init-choice-ai')).toBeFalsy();
    expect(detectCalls.some((u) => u.includes('jobId=j_ai'))).toBe(true);
    // 第一个工作流只做扫描：展示识别到的文档目录与当前配置差异，确认前不发起下载/初始化
    const dlg = document.body.querySelector('.ai-confirm-dlg');
    expect(dlg).toBeTruthy();
    expect(dlg!.textContent).toContain('D:/repo/docs/legacy');
    expect(dlg!.textContent).toContain('D:/repo/docs/knowledge');
    expect(applyPosts.length).toBe(0);
    expect(fn.mock.calls.some((c) => String(c[0]) === '/api/pipeline/init')).toBe(false);
    const footerBtns = Array.from(document.body.querySelectorAll('.el-dialog__footer .el-button')) as HTMLButtonElement[];
    const replaceBtn = footerBtns.find((b) => /Replace and initialize|替换并继续初始化/i.test(b.textContent || ''));
    expect(replaceBtn).toBeTruthy();
    replaceBtn!.click();
    for (let i = 0; i < 16; i++) await flushPromises();

    expect(docPosts.length).toBeGreaterThan(0);
    const lastDoc = docPosts[docPosts.length - 1];
    expect(lastDoc.knowledge).toMatchObject({ path: 'D:/repo/docs/knowledge', selected: true });
    expect(lastDoc.code).toMatchObject({ path: 'D:/repo/code', selected: true });
    expect(lastDoc.solution).toMatchObject({ path: 'D:/repo/docs/version', selected: true });
    expect(applyPosts[0].repos).toHaveLength(1);
    expect(applyPosts[0].repos[0].branch).toBe('main');
    expect(watchPosts[0]).toEqual({ enabled: true });
    expect(w.find('.doc-applied').exists()).toBe(true);
    expect(w.find('.doc-applied').text()).toContain('D:/repo/docs/knowledge');
    const initPost = fn.mock.calls.find((c) => String(c[0]) === '/api/pipeline/init' && c[1]?.method === 'POST');
    expect(initPost).toBeTruthy();
    expect(JSON.parse(String(initPost?.[1]?.body))).toMatchObject({
      base: 'D:/repo',
      repos: [{ url: 'https://example.com/a/repo.git', branch: 'main' }],
    });
    const applyIdx = fn.mock.calls.findIndex((c) => String(c[0]).startsWith('/api/pipeline/doc-analyze/apply') && c[1]?.method === 'POST');
    const initIdx = fn.mock.calls.findIndex((c) => String(c[0]) === '/api/pipeline/init' && c[1]?.method === 'POST');
    expect(applyIdx).toBeGreaterThan(-1);
    expect(initIdx).toBeGreaterThan(applyIdx);

    // apply 完成后自动发起文档梳理并直接写入（不弹确认框）
    for (let i = 0; i < 8; i++) await flushPromises();
    const auditPost = fn.mock.calls.find((c) => String(c[0]) === '/api/pipeline/doc-analyze/audit' && c[1]?.method === 'POST');
    expect(auditPost).toBeTruthy();
    expect(document.body.querySelector('.audit-dlg')).toBeFalsy();
    const writePost = fn.mock.calls.find((c) => String(c[0]) === '/api/pipeline/doc-analyze/audit/apply' && c[1]?.method === 'POST');
    expect(writePost).toBeTruthy();
    expect(JSON.parse(String(writePost?.[1]?.body)).report.summary).toBe('docs check');
    expect(w.find('.audit-hint').text()).toContain('1');
    expect(w.find('.doc-applied').text()).toContain('代码工具与复用规范.md');
    const scanPost = fn.mock.calls.find((c) => String(c[0]) === '/api/pipeline/scan' && c[1]?.method === 'POST');
    expect(scanPost).toBeTruthy();
    expect(w.text()).toMatch(/code generation and self-verification|代码生成与自验证/i);
    w.unmount();
  });

  it('点初始化直接 AI 识别：显示转圈和可点击会话，结果自动填入路径', async () => {
    vi.useFakeTimers();
    try {
      let statusCalls = 0;
      let detectPosted = false;
      const onOpenSession = vi.fn();
      const fn = vi.fn(async (url: string, init?: any) => {
        const u = String(url);
        if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/old', selected: true } });
        if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
        if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
        if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
        if (u.startsWith('/api/pipeline/init/status')) return ok({});
        if (u.startsWith('/api/pipeline/doc-analyze/status')) {
          if (!detectPosted) return ok({});
          statusCalls += 1;
          if (statusCalls === 1) {
            return ok({ jobId: 'j_ai', taskId: 'ds_doc', status: 3, result: { agentSessionId: 'ses_live', agentId: 'opencode' } });
          }
          return ok({
            jobId: 'j_ai', taskId: 'ds_doc', status: 1,
            result: {
              ok: true, base: 'D:/repo', codePath: 'D:/repo/code',
              slots: { code: 'D:/repo/code', knowledge: 'D:/repo/docs/knowledge', solution: '', workflow: '', experience: '', skills: '', rules: '' },
              sources: { code: 'default', knowledge: 'ai' },
              repos: [],
              errors: [],
              agentSessionId: 'ses_live', agentId: 'opencode',
            },
          });
        }
        if (u.startsWith('/api/pipeline/doc-analyze') && init?.method === 'POST') {
          detectPosted = true;
          return ok({ ok: true, jobId: 'j_ai', taskId: 'ds_doc', deduped: false });
        }
        return ok({});
      });
      vi.stubGlobal('fetch', fn);
      const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true, onOpenSession } as any, global: { plugins: [ElementPlus] } });
      await flushPromises();
      await flushPromises();

      const baseInput = w.findAll('.docinput').find((i) => (i.element as HTMLInputElement).value === 'D:/old');
      expect(baseInput).toBeTruthy();
      await baseInput!.setValue('D:/repo');
      await baseInput!.trigger('change');
      await flushPromises();
      await flushPromises();

      const initBtn = w.findAll('.bigbtn').find((b) => b.text().includes('Initialize'));
      expect(initBtn).toBeTruthy();
      await initBtn!.trigger('click');
      await flushPromises();
      await flushPromises();
      await flushPromises();

      const detectPost = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/doc-analyze') && !String(c[0]).includes('status') && !String(c[0]).includes('apply') && c[1]?.method === 'POST');
      expect(detectPost).toBeTruthy();
      expect(JSON.parse(String(detectPost?.[1]?.body))).toMatchObject({ base: 'D:/repo' });
      expect(w.find('.ai-spinner').exists()).toBe(true);
      const link = w.find('.ai-session-link');
      expect(link.exists()).toBe(true);
      expect(link.text()).toContain('ses_live');
      await link.trigger('click');
      expect(onOpenSession).toHaveBeenCalledWith('ses_live', 'opencode');

      for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1600);
      for (let i = 0; i < 12; i++) await flushPromises();
      expect(w.find('.ai-spinner').exists()).toBe(false);
      const dlg = document.body.querySelector('.ai-confirm-dlg');
      expect(dlg).toBeTruthy();
      expect(dlg!.textContent).toContain('D:/repo/docs/knowledge');
      expect(dlg!.textContent).toContain('D:/repo/code');
      const footerBtns = Array.from(document.body.querySelectorAll('.el-dialog__footer .el-button')) as HTMLButtonElement[];
      const confirmBtn = footerBtns.find((b) => /Confirm and initialize|确认并继续初始化/i.test(b.textContent || ''));
      expect(confirmBtn).toBeTruthy();
      confirmBtn!.click();
      for (let i = 0; i < 8; i++) await flushPromises();
      const values = w.findAll('.docinput').map((i) => (i.element as HTMLInputElement).value);
      expect(values).toContain('D:/repo/docs/knowledge');
      expect(values).toContain('D:/repo/code');
      w.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('AI 识别目录：弹出进度弹窗（转圈+工作流任务），点击任务进入工作流，完成后自动关闭', async () => {
    vi.useFakeTimers();
    try {
      let statusCalls = 0;
      let detectPosted = false;
      const onOpenSession = vi.fn();
      const wfPath = 'D:/repo/workflows/code_pipeline_scan';
      const fn = vi.fn(async (url: string, init?: any) => {
        const u = String(url);
        if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/repo', selected: true } });
        if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
        if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
        if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
        if (u.startsWith('/api/pipeline/init/status')) return ok({});
        if (u.startsWith('/api/pipeline/doc-analyze/status')) {
          if (!detectPosted) return ok({});
          statusCalls += 1;
          if (statusCalls === 1) {
            return ok({ jobId: 'j_ai', taskId: 'ds_doc', status: 3, result: { agentSessionId: 'ses_live', agentId: 'opencode', workflowPath: wfPath } });
          }
          return ok({
            jobId: 'j_ai', taskId: 'ds_doc', status: 1,
            result: {
              ok: true, base: 'D:/repo', codePath: 'D:/repo/code',
              workflowPath: wfPath,
              slots: { code: 'D:/repo/code', knowledge: 'D:/repo/docs/knowledge', solution: '', workflow: '', experience: '', skills: '', rules: '' },
              sources: { code: 'default', knowledge: 'ai' },
              repos: [],
              errors: [],
              agentSessionId: 'ses_live', agentId: 'opencode',
            },
          });
        }
        if (u.startsWith('/api/pipeline/doc-analyze') && init?.method === 'POST') {
          detectPosted = true;
          return ok({ ok: true, jobId: 'j_ai', taskId: 'ds_doc', deduped: false });
        }
        return ok({});
      });
      vi.stubGlobal('fetch', fn);
      const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true, onOpenSession } as any, global: { plugins: [ElementPlus] } });
      await flushPromises();
      await flushPromises();

      const baseInput = w.findAll('.docinput').find((i) => (i.element as HTMLInputElement).value === 'D:/repo');
      expect(baseInput).toBeTruthy();
      await baseInput!.setValue('D:/repo2');
      await baseInput!.trigger('change');
      await flushPromises();
      await flushPromises();
      const initBtn = w.findAll('.bigbtn').find((b) => b.text().includes('Initialize'));
      expect(initBtn).toBeTruthy();
      await initBtn!.trigger('click');
      await flushPromises();
      await flushPromises();
      await flushPromises();

      const prog = document.body.querySelector('.ai-progress-dlg');
      expect(prog).toBeTruthy();
      expect(w.find('.ai-spinner').exists()).toBe(true);
      const taskLink = prog!.querySelector('.ai-task-link') as HTMLButtonElement;
      expect(taskLink).toBeTruthy();
      expect(taskLink.textContent).toMatch(/查看任务|View task/);
      clearSchedulerOpen();
      taskLink.click();
      await flushPromises();
      expect(pendingSchedulerOpen.value).toMatchObject({ taskId: 'ds_doc', jobId: 'j_ai' });
      expect(onOpenSession).not.toHaveBeenCalled();
      clearSchedulerOpen();

      for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1600);
      for (let i = 0; i < 12; i++) await flushPromises();
      expect(document.body.querySelector('.ai-confirm-dlg')).toBeTruthy();
      expect(w.find('.ai-spinner').exists()).toBe(false);
      w.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CodeStats 服务器代码生成流水线', () => {
  it('本地流水线页签不展示红色 Server 页签；在「服务器代码生成流水线」页签整页内嵌 Server 页面', async () => {
    const fn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/remote/servers')) return ok({
        servers: [{ id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222, watched: true, ready: true, pipelines: [{ id: 'p1', name: '远端仓A' }, { id: 'p2', name: '远端仓B' }] }],
      });
      if (u.startsWith('/api/pipeline/remote/embed')) return ok({ url: 'http://10.0.0.5:22222/embed', token: 'tok', server: { id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222 } });
      if (u.startsWith('/api/audit/logs')) return ok({ logs: [], total: 0, page: 1, pageSize: 20 });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '本地仓', solutionDir: 'D:/sol', codeDir: 'D:/code' }] });
      if (u.startsWith('/api/pipeline/state')) return ok({ solutionDir: 'D:/sol', revs: {}, baseline: [], items: {} });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises(); await flushPromises();
    expect(w.findAll('.ptab.remote').length).toBe(0);
    expect(w.findAll('.ptab:not(.remote)').some((t) => t.text().includes('本地仓'))).toBe(true);
    const navBtn = w.findAll('.topnav .topbtn').find((b) => /服务器代码生成流水线|Server Code Generation Pipeline/.test(b.text()));
    expect(navBtn).toBeTruthy();
    expect(navBtn!.text()).toContain('10.0.0.5:22222');
    w.unmount();

    const w2 = mountC(CodeStats, { props: { tab: 'server:g1' as any } });
    await flushPromises(); await flushPromises();
    await flushPromises();
    const info = w2.find('.server-embed-info');
    expect(info.exists()).toBe(true);
    expect(info.text()).toContain('Srv');
    expect(info.text()).toContain('10.0.0.5:22222');
    const frame = w2.find('iframe.remote-embed-frame.standalone');
    expect(frame.exists()).toBe(true);
    expect(frame.attributes('src')).toBe('http://10.0.0.5:22222/embed');
    expect(w2.find('.docgrid').exists()).toBe(false);
    w2.unmount();
  });
});

describe('CodeStats 服务器代码生成流水线页签显示', () => {
  function remoteFetch(servers: unknown) {
    const fn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/remote/servers')) return ok({ servers });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '本地仓' }] });
      if (u.startsWith('/api/pipeline/state')) return ok({});
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    return fn;
  }

  it('远端流水线配置了路径时在代码生成流水线旁显示「服务器代码生成流水线」', async () => {
    remoteFetch([{ id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222, watched: false, ready: true, pipelines: [] }]);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises(); await flushPromises();
    const nav = w.findAll('.topnav .topbtn').map((b) => b.text());
    expect(nav[0]).toMatch(/代码生成流水线|Code Generation Pipeline/);
    expect(nav[1]).toMatch(/服务器代码生成流水线|Server Code Generation Pipeline/);
    expect(nav[1]).toContain('10.0.0.5:22222');
    w.unmount();
  });

  it('远端可达但未配置路径时仍显示「服务器代码生成流水线」；不可达且从未 ready 时不显示', async () => {
    remoteFetch([]);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises(); await flushPromises();
    expect(w.findAll('.topnav .topbtn').some((b) => /服务器代码生成流水线|Server Code Generation Pipeline/.test(b.text()))).toBe(false);
    w.unmount();

    remoteFetch([{ id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222, watched: true, ready: false, pipelines: [{ id: 'p1', name: '远端仓' }] }]);
    const w2 = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises(); await flushPromises();
    expect(w2.findAll('.topnav .topbtn').some((b) => /服务器代码生成流水线|Server Code Generation Pipeline/.test(b.text()))).toBe(true);
    w2.unmount();

    remoteFetch([{ id: 'g1', name: 'Srv', host: '10.0.0.5', port: 22222, watched: true, ready: false, error: 'unreachable', pipelines: [] }]);
    const w3 = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises(); await flushPromises();
    expect(w3.findAll('.topnav .topbtn').some((b) => /服务器代码生成流水线|Server Code Generation Pipeline/.test(b.text()))).toBe(false);
    w3.unmount();
  });

  it('接入多个配置了路径的 Server 时展示多个页签，各自内嵌对应服务器页面', async () => {
    const fn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/remote/servers')) return ok({
        servers: [
          { id: 'g1', name: 'SrvA', host: '10.0.0.5', port: 22222, watched: false, ready: true, pipelines: [] },
          { id: 'g2', name: 'SrvB', host: '10.0.0.6', port: 22222, watched: true, ready: true, pipelines: [] },
          { id: 'g3', name: 'SrvC', host: '10.0.0.7', port: 22222, watched: true, ready: false, error: 'unreachable', pipelines: [] },
        ],
      });
      if (u.startsWith('/api/pipeline/remote/embed?server=g1')) return ok({ url: 'http://10.0.0.5:22222/embed', token: 'tok1' });
      if (u.startsWith('/api/pipeline/remote/embed?server=g2')) return ok({ url: 'http://10.0.0.6:22222/embed', token: 'tok2' });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '本地仓' }] });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs', inlineDocs: true } });
    await flushPromises(); await flushPromises();
    const buttons = w.findAll('.topnav .topbtn');
    const serverTabs = buttons.filter((b) => /服务器代码生成流水线|Server Code Generation Pipeline/.test(b.text()));
    expect(serverTabs.length).toBe(2);
    expect(serverTabs[0].text()).toContain('10.0.0.5:22222');
    expect(serverTabs[1].text()).toContain('10.0.0.6:22222');
    expect(w.findAll('.topnav .topbtn').some((b) => b.text().includes('10.0.0.7:22222'))).toBe(false);
    expect(w.findAll('.topnav .topbtn')[1].text()).toContain('10.0.0.5:22222');

    await serverTabs[1].trigger('click');
    expect(w.emitted('update:tab')?.[0]).toEqual(['server:g2']);
    await w.setProps({ tab: 'server:g2' as any });
    await flushPromises(); await flushPromises(); await flushPromises();
    const frame = w.find('iframe.remote-embed-frame.standalone');
    expect(frame.exists()).toBe(true);
    expect(frame.attributes('src')).toBe('http://10.0.0.6:22222/embed');
    w.unmount();
  });
});

describe('CodeStats 代码生成流水线本机嵌入', () => {
  it('本机 docs 页签通过 iframe 加载 /embed，不直接渲染流水线内容', async () => {
    mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'docs' } });
    await flushPromises();
    const frame = w.find('iframe.remote-embed-frame.local');
    expect(frame.exists()).toBe(true);
    expect(frame.attributes('src')).toBe('/embed');
    expect(w.find('.docgrid').exists()).toBe(false);
    w.unmount();
  });

  it('外层 docs 页签（iframe 容器）刷新时不恢复识别进度弹窗，避免与嵌入页重复', async () => {
    let statusCalls = 0;
    const fn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/doc-update')) return ok({ base: { path: 'D:/repo', selected: true } });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [] });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/pipeline/init/status')) return ok({});
      if (u.startsWith('/api/pipeline/doc-analyze/status')) {
        statusCalls += 1;
        return ok({ jobId: 'j_ai', taskId: 'ds_doc', status: 3, result: {} });
      }
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(statusCalls).toBe(0);
    expect(document.body.querySelector('.ai-progress-dlg')).toBeNull();
    w.unmount();
  });

  it('独立页 /embed 渲染流水线内容本身，不再嵌套 iframe', async () => {
    mockFetch();
    const w = mountC(EmbedPipeline, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w.find('.docgrid').exists()).toBe(true);
    expect(w.find('iframe').exists()).toBe(false);
    w.unmount();
  });

  it('嵌入页点击任务后切到定时任务队列，并可返回流水线', async () => {
    mockFetch();
    requestSchedulerOpen({ taskId: 'auto_docs_update', jobId: 'j1', selectOnly: true });
    const w = mountC(EmbedPipeline, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w.find('.sched').exists()).toBe(true);
    expect(w.find('.docgrid').exists()).toBe(false);
    const back = w.find('.embed-back-btn');
    expect(back.exists()).toBe(true);
    await back.trigger('click');
    await flushPromises();
    expect(w.find('.docgrid').exists()).toBe(true);
    w.unmount();
    clearSchedulerOpen();
  });
});
