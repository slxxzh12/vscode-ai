// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import JobsView from './JobsView.vue';

function ok(data: unknown) { return { ok: true, text: async () => JSON.stringify(data) } as any; }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).startsWith('/api/scheduler/jobs')) {
      return ok({ jobs: [
        { jobId: 'old', status: 0, partitionId: 0, createTime: 1, lastUpdateTime: 1, paramStr: '{"task":{"name":"scan"}}' },
        { jobId: 'new', status: 1, partitionId: 3, createTime: 100, lastUpdateTime: 100, paramStr: '{"task":{"name":"report"}}' },
      ], summary: { queued: 1, running: 0, pending: 0, success: 1, failed: 0, total: 2 }, partitions: Array.from({ length: 16 }, (_, id) => ({ id, queued: id === 0 ? 1 : 0, running: 0, pending: 0 })), partitionCount: 16 });
    }
    if (url === '/api/scheduler/workers') return ok({ workers: [] });
    return ok({});
  }));
});

describe('JobsView', () => {
  it('用 Element Plus 表格平铺渲染作业并按时间倒序', async () => {
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.findAll('.partition-col').length).toBe(0);
    const rows = w.findAll('.el-table__row');
    expect(rows.length).toBe(2);
    expect(rows[0].text()).toContain('report');
    expect(rows[1].text()).toContain('scan');
    expect(rows[0].text()).toContain('P3');
    expect(w.find('.sum-queued .num').text()).toBe('1');
  });

  it('列表与详情展示清理时间 cleanTime，无 cleanTime 显示占位', async () => {
    const cleanTs = new Date('2026-12-29T12:00:00').getTime();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [
          { jobId: 'j_clean', status: 1, partitionId: 0, createTime: 100, lastUpdateTime: 100, cleanTime: cleanTs, paramStr: '{"task":{"name":"done"}}' },
          { jobId: 'j_noclean', status: 0, partitionId: 0, createTime: 50, lastUpdateTime: 50, paramStr: '{"task":{"name":"queued"}}' },
        ], summary: { queued: 1, running: 0, pending: 0, success: 1, failed: 0, total: 2 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.el-table__header').text()).toContain('Clean Time');
    const formatted = new Date(cleanTs).toLocaleString();
    const rows = w.findAll('.el-table__row');
    expect(rows[0].text()).toContain(formatted);
    expect(rows[1].text()).toContain('—');
    await rows[0].find('[data-action="job-detail"]').trigger('click');
    await flushPromises();
    const modal = w.find('[data-section="job-detail-modal"]');
    expect(modal.exists()).toBe(true);
    expect(modal.text()).toContain(formatted);
  });

  it('运行中显示动态下载图标；会话可点击在界面新页签打开', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_running', status: 3, partitionId: 0, createTime: 10, lastUpdateTime: 10,
          uniqueKey: 'uk-1', weight: 5, traceId: 'tr-1', result: JSON.stringify({ ngaSessionId: 'ses_x' }),
          paramStr: '{"task":{"name":"run"}}',
        }], summary: { queued: 0, running: 1, pending: 0, success: 0, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_running/resume') return ok({ ok: true, sessionId: 's1' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.running-spinner').exists()).toBe(false);
    expect(w.findAll('.job-qicon.is-running').length).toBeGreaterThan(0);
    expect(w.text()).toContain('uk-1');
    expect(w.text()).toContain('tr-1');
    expect(w.text()).toContain('5');
    await w.find('.sess-open').trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('s1', undefined);
  });

  it('调度中作业显示立即执行按钮并调用 run-now', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      calls.push(`${init?.method || 'GET'} ${url}`);
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_stuck', status: 3, partitionId: 0, createTime: 10, lastUpdateTime: 10,
          paramStr: '{"task":{"name":"stuck"}}',
        }], summary: { queued: 0, running: 1, pending: 0, success: 0, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const btn = w.find('[data-action="job-run-now"]');
    expect(btn.exists()).toBe(true);
    await btn.trigger('click');
    await flushPromises();
    expect(calls).toContain('POST /api/scheduler/jobs/j_stuck/run-now');
  });

  it('作业记录了 agent + 会话 ID 时，点击直接在新页签恢复会话', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_codegen', status: 1, partitionId: 0, createTime: 20, lastUpdateTime: 20,
          result: JSON.stringify({ agentSessionId: 'ses_codegen', agentId: 'nga' }),
          paramStr: '{"task":{"name":"代码生成：default"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null as any);
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('.sess-open').trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('ses_codegen', 'nga');
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('AI 类型任务点击整行或标题都在新页签打开会话，不展示右侧详情', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_ai_row', status: 1, partitionId: 0, createTime: 40, lastUpdateTime: 40,
          methodName: 'ai',
          result: JSON.stringify({ ngaSessionId: 'ses_ai_row' }),
          paramStr: '{"task":{"name":"AI 任务","type":"ai"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_ai_row/resume') return ok({ ok: true, sessionId: 's_ai_row' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    const row = w.find('.el-table__row');
    expect(row.find('.task-title-link').exists()).toBe(true);
    await row.trigger('click');
    await flushPromises();
    expect(w.find('.job-drawer').exists()).toBe(false);
    expect(onOpenSession).toHaveBeenCalledWith('s_ai_row', undefined);
  });

  it('AI 任务无结果会话时点击标题通过 resume 回到会话', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_ai_resume', status: 2, partitionId: 0, createTime: 41, lastUpdateTime: 41,
          methodName: 'ai',
          result: JSON.stringify({ error: 'interrupted' }),
          paramStr: '{"task":{"name":"中断AI任务","type":"ai"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 0, failed: 1, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_ai_resume/resume') return ok({ ok: true, sessionId: 's_recovered' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('.task-title-link');
    expect(link.exists()).toBe(true);
    await link.trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('s_recovered', undefined);
    expect(w.find('.job-drawer').exists()).toBe(false);
  }, 60000);

  it('点击任务标题在新页签打开会话，不弹出右侧详情', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_title', status: 1, partitionId: 0, createTime: 30, lastUpdateTime: 30,
          result: JSON.stringify({ agentSessionId: 'ses_title', agentId: 'nga' }),
          paramStr: '{"task":{"name":"标题跳转任务"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null as any);
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('.task-title-link');
    expect(link.exists()).toBe(true);
    expect(link.text()).toContain('标题跳转任务');
    await link.trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('ses_title', 'nga');
    expect(openSpy).not.toHaveBeenCalled();
    expect(w.find('.job-drawer').exists()).toBe(false);
    openSpy.mockRestore();
  }, 60000);

  it('失败代码生成任务点击标题按 sessionid 新开页签恢复，不展示右侧详情', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_cg_failed', status: 2, partitionId: 0, createTime: 50, lastUpdateTime: 50,
          methodName: 'codegen',
          result: JSON.stringify({ status: 'failed', error: 'ai-failed', agentSessionId: 'ses_failed', agentId: 'developer' }),
          paramStr: '{"task":{"name":"代码生成：US0001","type":"codegen"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 0, failed: 1, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('.task-title-link').trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('ses_failed', 'developer');
    expect(w.find('.job-drawer').exists()).toBe(false);
  }, 60000);

  it('initialType 支持流水线任务筛选（pipeline）', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_pipe', status: 1, partitionId: 0, createTime: 50, lastUpdateTime: 50,
          methodName: 'shell', groupName: 'pipeline',
          paramStr: JSON.stringify({ task: { name: '开发工作流', type: 'shell', groupName: 'pipeline' } }),
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { props: { initialType: 'pipeline' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(calls.some((u) => u.startsWith('/api/scheduler/jobs?') && u.includes('type=pipeline'))).toBe(true);
    expect(w.find('.el-table__row').exists()).toBe(true);
    w.unmount();
  }, 60000);

  it('initialType 按任务类型筛选（codegen）', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_cg', status: 1, partitionId: 0, createTime: 50, lastUpdateTime: 50,
          methodName: 'codegen',
          paramStr: JSON.stringify({ task: { name: '代码生成：x', type: 'codegen' } }),
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { props: { initialType: 'codegen' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(calls.some((u) => u.startsWith('/api/scheduler/jobs?') && u.includes('type=codegen'))).toBe(true);
    w.unmount();
  }, 60000);

  it('selectOnly 按作业 ID 筛选并选中，不弹出右侧详情', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_wf', status: 3, partitionId: 0, createTime: 50, lastUpdateTime: 50,
          methodName: 'ai',
          paramStr: JSON.stringify({ task: { name: '工作流任务 · 流程', type: 'ai', ai: { workflowPublishTaskId: 'pub1' } } }),
        }], summary: { queued: 0, running: 1, pending: 0, success: 0, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { props: { initialTaskId: 't_wf', initialJobId: 'j_wf', selectOnly: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(calls.some((u) => u.startsWith('/api/scheduler/jobs?') && u.includes('jobId=j_wf'))).toBe(true);
    expect(w.find('.el-table__row').exists()).toBe(true);
    expect(w.find('.job-drawer').exists()).toBe(false);
  }, 60000);

  it('发布工作流的作业点击标题或整行也恢复会话，不展示右侧详情', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_wf2', status: 1, partitionId: 0, createTime: 60, lastUpdateTime: 60,
          methodName: 'ai',
          result: JSON.stringify({ ngaSessionId: 'ses_wf2' }),
          paramStr: JSON.stringify({ task: { name: '工作流任务 · 流程', type: 'ai', ai: { workflowPublishTaskId: 'pub1' } } }),
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_wf2/resume') return ok({ ok: true, sessionId: 's_wf2' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('.task-title-link');
    expect(link.exists()).toBe(true);
    await link.trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('s_wf2', undefined);
    expect(w.find('.job-drawer').exists()).toBe(false);
  }, 60000);

  it('作业详情展示工作流地址、工作目录与运行 Agent，并可保存到任务队列', async () => {
    vi.stubGlobal('alert', vi.fn());
    const patchBodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_cfg', status: 0, partitionId: 0, createTime: 80, lastUpdateTime: 80,
          methodName: 'ai',
          paramStr: JSON.stringify({
            task: {
              id: 't_cfg', name: '配置任务', type: 'ai',
              ai: { source: 'prompt', prompt: 'p', workflowDir: 'D:/old_wf' },
              runCwd: 'D:/old_cwd', agentId: 'nga',
            },
          }),
        }], summary: { queued: 1, running: 0, pending: 0, success: 0, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/agents') return ok({ default: 'nga', agents: [{ id: 'nga', name: 'nga' }, { id: 'opencode', name: 'OpenCode' }] });
      if (url === '/api/scheduler/jobs/j_cfg/task-config') {
        if (typeof init.body === 'string') patchBodies.push(init.body);
        const body = JSON.parse(init.body || '{}');
        return ok({
          ok: true, taskUpdated: true,
          job: {
            jobId: 'j_cfg', status: 0, partitionId: 0, createTime: 80, lastUpdateTime: 80,
            methodName: 'ai',
            paramStr: JSON.stringify({
              task: {
                id: 't_cfg', name: '配置任务', type: 'ai',
                ai: { source: 'prompt', prompt: 'p', workflowDir: body.workflowPath },
                runCwd: body.cwd, agentId: body.agentId,
              },
            }),
          },
        });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="job-detail"]').trigger('click');
    await flushPromises();
    const cfg = w.find('[data-section="job-task-config"]');
    expect(cfg.exists()).toBe(true);
    const inputs = cfg.findAll('input.tce-input');
    expect(inputs).toHaveLength(2);
    expect((inputs[0].element as HTMLInputElement).value).toBe('D:/old_wf');
    expect((inputs[1].element as HTMLInputElement).value).toBe('D:/old_cwd');
    expect(cfg.text()).toContain('nga');
    await inputs[0].setValue('D:/new_wf');
    await inputs[1].setValue('D:/new_cwd');
    await cfg.find('.tce-save').trigger('click');
    await flushPromises();
    expect(patchBodies.length).toBeGreaterThan(0);
    expect(JSON.parse(patchBodies[0])).toEqual({
      workflowPath: 'D:/new_wf', cwd: 'D:/new_cwd', agentId: 'nga',
    });
  }, 60000);

  it('失败作业操作列最左侧可点重试，弹框选择 agent 后提交', async () => {
    const retryBodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_fail', status: 2, partitionId: 0, createTime: 70, lastUpdateTime: 70,
          methodName: 'ai',
          paramStr: JSON.stringify({ task: { name: '失败任务', type: 'ai', agentId: 'nga', ai: { agent: 'developer' } } }),
        }], summary: { queued: 0, running: 0, pending: 0, success: 0, failed: 1, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/agents') return ok({ agents: ['developer', 'document'] });
      if (url === '/api/agents') return ok({ default: 'nga', agents: [{ id: 'nga', name: 'nga' }, { id: 'opencode', name: 'OpenCode' }] });
      if (url === '/api/scheduler/jobs/j_fail/retry') {
        if (typeof init.body === 'string') retryBodies.push(init.body);
        return ok({ ok: true });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const firstHeader = w.find('.el-table__header th');
    expect(firstHeader.text()).toContain('Actions');
    const retryBtn = w.find('[data-action="job-retry"]');
    expect(retryBtn.exists()).toBe(true);
    await retryBtn.trigger('click');
    await flushPromises();
    const modal = w.find('[data-section="job-retry-modal"]');
    expect(modal.exists()).toBe(true);
    expect(modal.findAll('.retry-agent-row')).toHaveLength(1);
    const confirm = modal.findAll('.acts button').find((b) => b.text().includes('Retry'));
    expect(confirm).toBeTruthy();
    await confirm!.trigger('click');
    await flushPromises();
    expect(retryBodies.length).toBeGreaterThan(0);
    expect(JSON.parse(retryBodies[0])).toEqual({ agentId: 'nga', fresh: true });
  }, 60000);

  it('文档仓初始化作业记录会话后可点击标题跳转到 agent 会话', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_init', status: 1, partitionId: 0, createTime: 60, lastUpdateTime: 60,
          methodName: 'init',
          result: JSON.stringify({ ok: true, agentSessionId: 'ses_init', agentId: 'nga' }),
          paramStr: '{"task":{"name":"代码仓智能初始化","type":"init"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('.task-title-link');
    expect(link.exists()).toBe(true);
    await link.trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('ses_init', 'nga');
    expect(w.find('.job-drawer').exists()).toBe(false);
  }, 60000);

  it('初始化任务排队/进行中且尚无会话时标题不可点击，点击行只开详情不触发恢复', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_init_running', status: 3, partitionId: 0, createTime: 61, lastUpdateTime: 61,
          methodName: 'init',
          result: JSON.stringify({ ok: false }),
          paramStr: '{"task":{"name":"代码仓智能初始化","type":"init"}}',
        }], summary: { queued: 0, running: 1, pending: 0, success: 0, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    });
    vi.stubGlobal('fetch', fetchFn);
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.task-title-link').exists()).toBe(false);
    expect(w.find('.sess-open').exists()).toBe(false);
    await w.find('.el-table__row').trigger('click');
    await flushPromises();
    expect(w.find('[data-section="job-detail-modal"]').exists()).toBe(true);
    expect(fetchFn.mock.calls.some((c) => String(c[0]).includes('/resume'))).toBe(false);
    expect(onOpenSession).not.toHaveBeenCalled();
  }, 60000);
});
