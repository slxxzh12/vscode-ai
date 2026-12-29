// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import SchedulerReportView from './SchedulerReportView.vue';
import { t } from '../i18n';

const task = { id: 't1', name: 'scan', enabled: true, type: 'shell', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } } as any;
const jobs = [
  { jobId: 'j1', status: 1, createTime: 1, runtime: 5, result: JSON.stringify({ reportMarkdown: '# 报告一' }) },
  { jobId: 'j2', status: 2, createTime: 2, runtime: 7, result: JSON.stringify({ reportMarkdown: '# 报告二' }) },
];

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ steps: [], prompt: '' }) } as any)));
});

function mountView(over = {}) {
  return mountC(SchedulerReportView, {
    props: {
      task,
      loadJobs: vi.fn(async () => jobs),
      onBack: vi.fn(),
      ...over,
    },
    global: { plugins: [ElementPlus] },
  });
}

describe('SchedulerReportView', () => {
  it('加载历史作业并默认渲染第一条报告', async () => {
    const w = mountView();
    await flushPromises();
    expect(w.findAll('.report-item').length).toBe(2);
    expect(w.find('.md-body').html()).toContain('<h1>报告一</h1>');
  });

  it('详情展示任务信息与命令，默认 shell 定时任务也可查看详情', async () => {
    const shellTask = {
      ...task,
      name: '默认开发工作流',
      type: 'shell',
      command: 'node check.js',
      language: 'zh-CN',
      uniqueKey: 'wftimer:200',
      nextRunAt: 1700000000000,
    } as any;
    const w = mountView({ task: shellTask });
    await flushPromises();
    const info = w.find('[data-section="task-detail"]');
    expect(info.exists()).toBe(true);
    expect(info.text()).toContain(t('sched.detail.task_info'));
    expect(info.text()).toContain(t('sched.type.shell'));
    expect(info.text()).toContain(t('sched.enabled'));
    expect(info.text()).toContain(t('sched.every', { every: 1, unit: t('sched.unit.hour') }));
    expect(info.text()).toContain('wftimer:200');
    expect(w.find('.prompt-title').text()).toBe(t('sched.field.command'));
    expect(w.find('.prompt-text').text()).toBe('node check.js');
  });

  it('切换作业显示对应报告', async () => {
    const w = mountView();
    await flushPromises();
    await w.findAll('.report-item')[1].trigger('click');
    await flushPromises();
    expect(w.find('.md-body').html()).toContain('<h1>报告二</h1>');
  });

  it('空历史显示空状态', async () => {
    const w = mountView({ loadJobs: vi.fn(async () => []) });
    await flushPromises();
    expect(w.find('.rv-empty').exists()).toBe(true);
  });

  it('有 sessionId 时可打开会话', async () => {
    const onOpenSession = vi.fn();
    const w = mountView({
      loadJobs: vi.fn(async () => [{ jobId: 'j1', status: 1, createTime: 1, result: JSON.stringify({ sessionId: 's1', reportMarkdown: '# r' }) }]),
      onOpenSession,
    });
    await flushPromises();
    await w.find('.rv-session').trigger('click');
    expect(onOpenSession).toHaveBeenCalledWith('s1');
  });

  it('只有 ngaSessionId 时通过 resume 打开会话', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => ({ ok: true, sessionId: 's2' }) } as any;
    }));
    const onOpenSession = vi.fn();
    const w = mountView({
      loadJobs: vi.fn(async () => [{ jobId: 'j1', status: 1, createTime: 1, result: JSON.stringify({ ngaSessionId: 'nga1', reportMarkdown: '# r' }) }]),
      onOpenSession,
    });
    await flushPromises();
    await w.find('.rv-session').trigger('click');
    await flushPromises();
    expect(calls.some((u) => u === '/api/scheduler/jobs/j1/resume')).toBe(true);
    expect(onOpenSession).toHaveBeenCalledWith('s2');
  });

  it('详情展示任务目录，点击通知界面进入该目录并返回列表', async () => {
    const folder = 'C:/proj/巡检【Daily：0300】';
    const events: any[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('df-open-folder', listener);
    const onBack = vi.fn();
    const w = mountView({ task: { ...task, cwd: folder }, onBack });
    await flushPromises();
    const link = w.find('.rv-folder');
    expect(link.exists()).toBe(true);
    expect(link.text()).toContain(folder);
    await link.trigger('click');
    expect(events).toEqual([{ path: folder }]);
    expect(onBack).toHaveBeenCalled();
    window.removeEventListener('df-open-folder', listener);
  });

  it('无 cwd 时回退展示提示词文件所在目录', async () => {
    const w = mountView({ task: { ...task, cwd: null, filePath: 'C:/proj/任务/描述.md' } });
    await flushPromises();
    expect(w.find('.rv-folder').text()).toContain('C:/proj/任务');
  });

  it('工作流任务详情展示运行日志并可继续执行失败作业', async () => {
    const failedJob = { jobId: 'j1', status: 2, createTime: 1, runtime: 5, result: JSON.stringify({ reportMarkdown: '# r' }) };
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method || 'GET' });
      if (String(url).endsWith('/continue')) return { ok: true, json: async () => ({ job: { jobId: 'j2', status: 0 } }) } as any;
      return { ok: true, json: async () => ({}) } as any;
    }));
    const wfTask = { ...task, type: 'ai', ai: { source: 'prompt', prompt: 'g', workflowDir: 'C:/proj/wf' } } as any;
    const loadJobs = vi.fn(async () => [failedJob]);
    const loadJobLog = vi.fn(async () => '{"type":"text","text":"正在执行第一步"}');
    const w = mountView({ task: wfTask, loadJobs, loadJobLog });
    await flushPromises();
    expect(loadJobLog).toHaveBeenCalledWith('j1');
    expect(w.find('.rv-process-text').text()).toContain('正在执行第一步');
    await w.find('.rv-continue').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.url === '/api/scheduler/jobs/j1/continue' && c.method === 'POST')).toBe(true);
    expect(w.findAll('.report-item').length).toBe(1);
  });

  it('失败作业详情可选择运行 Agent 并重试新开会话', async () => {
    const failedJob = { jobId: 'j1', status: 2, createTime: 1, runtime: 5, result: JSON.stringify({ reportMarkdown: '# r' }) };
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body });
      if (url === '/api/agents') {
        return { ok: true, json: async () => ({ default: 'nga', agents: [{ id: 'nga', name: 'nga' }, { id: 'opencode', name: 'OpenCode' }] }) } as any;
      }
      if (String(url).endsWith('/retry')) return { ok: true, json: async () => ({ job: { jobId: 'j2', status: 0 } }) } as any;
      return { ok: true, json: async () => ({}) } as any;
    }));
    const w = mountView({ loadJobs: vi.fn(async () => [failedJob]) });
    await flushPromises();
    expect(w.find('.rv-agent-select').exists()).toBe(true);
    await w.find('.rv-retry').trigger('click');
    await flushPromises();
    const hit = calls.find((c) => c.url === '/api/scheduler/jobs/j1/retry');
    expect(hit?.method).toBe('POST');
    expect(JSON.parse(hit!.body!)).toEqual({ agentId: '', fresh: true });
  });

  it('点击 AI 任务按 sha256 选中并展示原始提示词与版本', async () => {
    const aiTask = {
      ...task,
      type: 'ai',
      ai: { source: 'prompt', prompt: 'new prompt' },
      promptHash: 'h2',
    } as any;
    const loadPrompts = vi.fn(async () => ({
      prompts: [
        { id: 2, taskId: 't1', prompt: 'new prompt', hash: 'h2', employeeId: 'E2', createIP: '10.0.0.2', createdAt: 200 },
        { id: 1, taskId: 't1', prompt: 'old prompt', hash: 'h1', employeeId: 'E1', createIP: '10.0.0.1', createdAt: 100 },
      ],
      activeId: 2,
    }));
    const w = mountView({ task: aiTask, loadPrompts });
    await flushPromises();
    expect(loadPrompts).toHaveBeenCalledWith('t1', 'h2');
    expect(w.find('.prompt-text').text()).toBe('new prompt');
    expect(w.find('.prompt-hash').text()).toContain('h2');
    expect(w.find('.prompt-meta').text()).toContain('E2');
    expect(w.findAll('.prompt-ver option').length).toBe(2);
    expect(w.find('.prompt-edit').exists()).toBe(false);
  });
});
