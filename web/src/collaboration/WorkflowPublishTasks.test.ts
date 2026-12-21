// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import WorkflowPublishTasks from './WorkflowPublishTasks.vue';
import { pendingSchedulerOpen, clearSchedulerOpen } from '../scheduler/schedulerIntent';

function okJson(body: unknown) { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response); }

beforeEach(() => {
  clearSchedulerOpen();
  vi.restoreAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => okJson({
    tasks: [{
      id: 'pub1', name: 'time.zip', createdAt: 1000,
      workflows: [{ id: 'time', label: 'time' }],
      targets: [
        { machineId: 'm1', label: 'me', status: 'running', local: true },
        { machineId: 'm2', label: 'remote', status: 'done' },
      ],
      schedulerJobs: [{ schedulerTaskId: 't_wf', jobId: 'j_wf', workflowId: 'time', status: 'running' }],
    }],
  })));
});

describe('WorkflowPublishTasks', () => {
  it('点击已发布的工作流进入任务队列并按作业 ID 筛选', async () => {
    const w = mountC(WorkflowPublishTasks);
    await flushPromises();
    const row = w.find('tbody tr');
    expect(row.classes()).toContain('clickable');
    await row.trigger('click');
    expect(pendingSchedulerOpen.value).toEqual({ taskId: 't_wf', jobId: 'j_wf', selectOnly: true });
    const sp = new URLSearchParams(window.location.search);
    expect(sp.get('schedTaskId')).toBe('t_wf');
    expect(sp.get('schedJobId')).toBe('j_wf');
    expect(sp.get('schedSelectOnly')).toBe('1');
    w.unmount();
  });

  it('点击非本机执行的机器行不跳转任务队列', async () => {
    const w = mountC(WorkflowPublishTasks);
    await flushPromises();
    const rows = w.findAll('tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[1].classes()).not.toContain('clickable');
    await rows[1].trigger('click');
    expect(pendingSchedulerOpen.value).toBeNull();
    w.unmount();
  });
});
