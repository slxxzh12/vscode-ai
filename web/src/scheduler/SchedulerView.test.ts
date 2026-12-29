// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import SchedulerView from './SchedulerView.vue';
import { requestSchedulerPrompt, clearSchedulerPrompt } from './schedulerIntent';
import { t } from '../i18n';

function ok(data: unknown) { return { ok: true, text: async () => JSON.stringify(data), json: async () => data } as any; }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [{ id: 't1', name: 'scan', enabled: true, type: 'shell', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } }] });
    if (url === '/api/scheduler/summary') return ok({ total: 5, success: 2, failed: 1, running: 0, queued: 1, pending: 1 });
    if (String(url).startsWith('/api/scheduler/jobs?')) return ok({ jobs: [] });
    return ok({});
  }));
});

async function mountTasks() {
  const w = mountC(SchedulerView, { props: { terminal: { on: () => () => {} } }, global: { plugins: [ElementPlus] } });
  await flushPromises();
  // 任务队列已调整为第一页签；旧用例按定时任务页断言，先切到「定时任务」页签
  await w.findAll('.main-tabs button')[1].trigger('click');
  await flushPromises();
  return w;
}

describe('SchedulerView', () => {
  it('顶部显示总成功/总失败，点任务弹框展示详情并可进入报告', async () => {
    const w = await mountTasks();
    expect(w.find('.sum-success .num').text()).toBe('2');
    expect(w.find('.sum-failed .num').text()).toBe('1');
    await w.find('.row').trigger('click');
    await flushPromises();
    const modal = w.find('.task-info-modal');
    expect(modal.exists()).toBe(true);
    expect(modal.text()).toContain('scan');
    expect(modal.text()).toContain(t('sched.type.shell'));
    expect(modal.text()).toContain(t('sched.enabled'));
    expect(w.find('.row').exists()).toBe(true);
    await modal.find('.task-info-acts button.primary').trigger('click');
    await flushPromises();
    expect(w.find('.sched-modal-mask').exists()).toBe(true);
    expect(w.find('.sched-modal .report-view').exists()).toBe(true);
  });

  it('默认目录定时任务点击弹出详情框并展示命令、目录与最近作业信息', async () => {
    const folder = 'C:/proj/默认工作流';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [{
        id: 'wft1', name: '开发工作流', enabled: true, type: 'shell', command: 'node check.js',
        uniqueKey: 'wftimer:200', workflowDir: folder, nextRunAt: 1700000000000,
        schedule: { mode: 'interval', interval: { every: 15, unit: 'second' } },
        recentJobs: [{ jobId: 'j9', status: 1, createTime: 1700000000000, runtime: 12 }],
      }] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (String(url).startsWith('/api/scheduler/jobs?')) return ok({ jobs: [] });
      return ok({});
    }));
    const w = await mountTasks();
    await w.find('.row').trigger('click');
    await flushPromises();
    const modal = w.find('.task-info-modal');
    expect(modal.exists()).toBe(true);
    expect(modal.text()).toContain(t('sched.detail.task_info'));
    expect(modal.text()).toContain('wftimer:200');
    expect(modal.text()).toContain(folder);
    expect(modal.text()).toContain('node check.js');
    expect(modal.text()).toContain('j9');
  });

  it('定时任务总开关只在定时任务页签内，默认关闭且切换会调用后端并更新状态', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    let enabled = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
      if (url === '/api/scheduler/master-switch' && method === 'GET') return ok({ enabled });
      if (url === '/api/scheduler/master-switch' && method === 'POST') { enabled = !!JSON.parse(init.body).enabled; return ok({ ok: true, enabled }); }
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (String(url).startsWith('/api/scheduler/jobs?')) return ok({ jobs: [] });
      return ok({});
    }));
    const w = mountC(SchedulerView, { props: { terminal: { on: () => () => {} } }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.bar .master-switch').exists()).toBe(false);
    expect(w.find('.main-tabs + .master-switch').exists()).toBe(false);
    await w.findAll('.main-tabs button')[1].trigger('click');
    await flushPromises();
    expect(w.find('.body .master-switch').exists()).toBe(true);
    expect(w.find('.master-switch .master-label').text()).toMatch(/开启定时任务|Enable scheduled tasks/);
    const sw = w.findComponent({ name: 'ElSwitch' });
    expect(sw.exists()).toBe(true);
    expect(sw.props('modelValue')).toBe(false);
    await sw.vm.$emit('change', true);
    await flushPromises();
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/scheduler/master-switch' && c.body.enabled === true)).toBe(true);
    expect(sw.props('modelValue')).toBe(true);
    w.unmount();
  });

  it('总开关关闭时下面任务列表显示灰色，开启后恢复', async () => {
    let enabled = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      if (url === '/api/scheduler/master-switch' && method === 'GET') return ok({ enabled });
      if (url === '/api/scheduler/master-switch' && method === 'POST') { enabled = !!JSON.parse(init.body).enabled; return ok({ ok: true, enabled }); }
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [{ id: 't1', name: 'scan', enabled: true, type: 'shell', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } }] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (String(url).startsWith('/api/scheduler/jobs?')) return ok({ jobs: [] });
      return ok({});
    }));
    const w = await mountTasks();
    expect(w.find('.list').classes()).toContain('master-off');
    const sw = w.findComponent({ name: 'ElSwitch' });
    await sw.vm.$emit('change', true);
    await flushPromises();
    expect(w.find('.list').classes()).not.toContain('master-off');
    await sw.vm.$emit('change', false);
    await flushPromises();
    expect(w.find('.list').classes()).toContain('master-off');
    w.unmount();
  });

  it('没有任务时显示空白提示，可直接选择目录新建（不弹聊天界面）', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (url === '/api/scheduler/pick-folder') return ok({ path: 'C:/proj/repo' });
      if (url === '/api/scheduler/scan-task-dirs') return ok({ found: 0, created: 0, updated: 0, tasks: [] });
      if (url === '/api/scheduler/scan-skills') return ok({ skills: [] });
      return ok({});
    }));
    const w = await mountTasks();
    await flushPromises();
    expect(w.find('.blank').exists()).toBe(true);
    expect(w.find('.blank-title').exists()).toBe(true);
    expect(w.find('.blank-hint').exists()).toBe(true);
    await w.find('.blank button').trigger('click');
    await flushPromises();
    expect(w.find('.chat-overlay').exists()).toBe(false);
    expect(w.find('.dir-task-modal').exists()).toBe(true);
  });

  it('编辑任务时可选类型：普通命令 / AI 命令 / 更新文档', async () => {
    // 用 beforeEach 的 t1（shell）任务：新建任务已精简、不再显示类型选择，编辑时才展示。
    const w = await mountTasks();
    await flushPromises();
    await w.findAll('.row .acts button')[4].trigger('click'); // edit
    await flushPromises();
    const typeSelect = w.find('.modal').findAll('select')[0];
    const values = typeSelect.findAll('option').map((o) => o.attributes('value'));
    expect(values).toEqual(['shell', 'ai', 'docs']);
    await typeSelect.setValue('shell');
    expect(w.find('.shell-hint').exists()).toBe(true);
    await typeSelect.setValue('docs');
    expect(w.find('.shell-hint').text()).toContain('git pull');
  });

  it('编辑 AI 任务时展示任务目录，点击通知界面进入该文件夹', async () => {
    const folder = 'C:/proj/夜间任务【Daily：0300】【RunAt：20261216_0300】';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [{ id: 'ai1', name: '夜间任务', enabled: true, type: 'ai', cwd: folder, filePath: `${folder}/描述.md`, ai: { source: 'prompt', prompt: 'x' }, schedule: { mode: 'daily', daily: { at: '03:00', weekdays: [] } } }] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (String(url).startsWith('/api/scheduler/tasks/ai1/prompts')) return ok({ prompts: [], activeId: null });
      return ok({});
    }));
    const events: any[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('df-open-folder', listener);
    const w = await mountTasks();
    await flushPromises();
    await w.findAll('.row .acts button')[4].trigger('click');
    await flushPromises();
    expect(w.find('.modal').html()).not.toContain('Topic');
    expect(w.find('.modal .fileinp').exists()).toBe(false);
    expect(w.find('.sched-advanced').exists()).toBe(false);
    const link = w.find('.task-folder-link');
    expect(link.exists()).toBe(true);
    expect(link.text()).toContain(folder);
    await link.trigger('click');
    expect(events).toEqual([{ path: folder }]);
    window.removeEventListener('df-open-folder', listener);
    w.unmount();
  });

  it('新增任务入口选择目录、勾选 skill、选择周期后创建目录定时任务', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url) && method === 'GET') return ok({ tasks: [] });
      if (url === '/api/scheduler/pick-folder') return ok({ path: 'C:/proj/repo' });
      if (url === '/api/scheduler/scan-task-dirs') return ok({ found: 0, created: 0, updated: 0, tasks: [] });
      if (url === '/api/scheduler/scan-skills') return ok({ skills: [
        { id: '.opencode/skills/alpha', name: 'alpha', group: '', path: '.opencode/skills/alpha' },
        { id: '.opencode/skills/beta', name: 'beta', group: '', path: '.opencode/skills/beta' },
      ] });
      if (url === '/api/scheduler/dir-task') return ok({
        task: { id: 't1', name: '夜间任务' },
        folder: 'C:/proj/夜间任务【Daily：0300】',
        parentDir: 'C:/proj',
      });
      if (url === '/api/scheduler/task-dirs') return ok({ dir: 'C:/proj', added: true, folders: ['夜间任务【Daily：0300】'], found: 1, created: 0, updated: 0, tasks: [] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      return ok({});
    }));
    const w = await mountTasks();
    await flushPromises();
    await w.find('.create-ai').trigger('click');
    await flushPromises();
    expect(w.find('.chat-overlay').exists()).toBe(false);
    expect(w.find('.dir-task-modal').exists()).toBe(true);
    expect(w.findAll('.dir-skill-item').length).toBe(2);
    await w.find('.dir-task-field input').setValue('夜间任务');
    await w.find('.dir-task-agent').setValue('developer');
    await w.findAll('.dir-skill-item input')[0].setValue(true);
    await w.find('.dir-task-schedule select').setValue('daily');
    await w.find('.dir-task-schedule input[type="time"]').setValue('03:00');
    await w.find('.dir-task-acts button.primary').trigger('click');
    await flushPromises();
    const post = calls.find((c) => c.url === '/api/scheduler/dir-task' && c.method === 'POST');
    expect(post).toBeTruthy();
    expect(post!.body.dir).toBe('C:/proj/repo');
    expect(post!.body.name).toBe('夜间任务');
    expect(post!.body.agent).toBe('developer');
    expect(post!.body.skills.map((s: any) => s.id)).toEqual(['.opencode/skills/alpha']);
    expect(post!.body.schedule).toEqual({ mode: 'daily', daily: { at: '03:00', weekdays: [] } });
    expect(post!.body.retentionMs).toBe(90 * 86400000);
    expect(w.find('.dir-task-modal').exists()).toBe(false);
    w.unmount();
  });

  it('直接选 skill 目录会回到项目根并预选该 skill；选择工作流后只提交工作流', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const wfDir = 'C:/proj/.opencode/workflows/100_发布';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url) && method === 'GET') return ok({ tasks: [] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (url === '/api/scheduler/pick-folder') return ok({ path: 'C:/proj/.opencode/skills/alpha' });
      if (url === '/api/scheduler/scan-task-dirs') return ok({ found: 0, created: 0, updated: 0, tasks: [] });
      if (url === '/api/scheduler/scan-skills') return ok({
        projectRoot: 'C:/proj',
        inferred: true,
        focusSkill: '.opencode/skills/alpha',
        skills: [{ id: '.opencode/skills/alpha', name: 'alpha', group: '', path: '.opencode/skills/alpha' }],
        workflows: [{ id: '100_发布', name: '发布', dir: wfDir, path: '.opencode/workflows/100_发布', steps: [
          { file: '100_A.md', label: 'A' }, { file: '200_B.md', label: 'B' },
        ] }],
      });
      if (url === '/api/scheduler/dir-task') return ok({ task: { id: 't1' }, folder: 'C:/proj/发布任务', parentDir: 'C:/proj' });
      return ok({});
    }));
    const w = await mountTasks();
    await flushPromises();
    await w.find('.create-ai').trigger('click');
    await flushPromises();
    expect(w.find('.dir-task-dir').text()).toContain('C:/proj');
    const skillBox = w.find('.dir-skill-item input');
    expect((skillBox.element as HTMLInputElement).checked).toBe(true);
    expect(w.findAll('.dir-workflow-item').length).toBe(1);
    expect(w.find('.dir-workflow-item').text()).toContain('100_A.md');
    await w.find('.dir-workflow-item input').setValue(true);
    expect((skillBox.element as HTMLInputElement).checked).toBe(false);
    await w.find('.dir-task-name, .dir-task-field input').setValue('发布任务');
    await w.find('.dir-task-acts button.primary').trigger('click');
    await flushPromises();
    const post = calls.find((c) => c.url === '/api/scheduler/dir-task' && c.method === 'POST');
    expect(post).toBeTruthy();
    expect(post!.body.dir).toBe('C:/proj');
    expect(post!.body.skills).toEqual([]);
    expect(post!.body.workflow.dir).toBe(wfDir);
    w.unmount();
  });

  it('工具栏「添加任务列表目录」选择目录后展示勾选列表，确认只提交勾选文件夹', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const timerName = '发布【Timer：209912201030】';
    const dailyName = '巡检【Daily：0300】';
    const expiredName = '过期【Timer：202001010800】';
    const addedName = '已加【Every：1h】';
    const futureTs = new Date(2099, 11, 20, 10, 30).getTime();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      const method = init.method || 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (url === '/api/scheduler/pick-folder') return ok({ path: 'C:/tasks' });
      if (url === '/api/scheduler/scan-task-dirs') return ok({ dir: 'C:/tasks', found: 4, tasks: [
        { folder: `C:/tasks/${timerName}`, folderName: timerName, label: timerName, kind: 'timer', marker: '【Timer：209912201030】', timerAt: futureTs, schedule: null, expired: false, existing: false, descriptionFile: `C:/tasks/${timerName}/描述.md` },
        { folder: `C:/tasks/${dailyName}`, folderName: dailyName, label: dailyName, kind: 'recurring', marker: '【Daily：0300】', timerAt: null, schedule: { mode: 'daily', daily: { at: '03:00', weekdays: [] } }, expired: false, existing: false, descriptionFile: `C:/tasks/${dailyName}/描述.md` },
        { folder: `C:/tasks/${expiredName}`, folderName: expiredName, label: expiredName, kind: 'timer', marker: '【Timer：202001010800】', timerAt: 1000, schedule: null, expired: true, existing: false, descriptionFile: `C:/tasks/${expiredName}/描述.md` },
        { folder: `C:/tasks/${addedName}`, folderName: addedName, label: addedName, kind: 'recurring', marker: '【Every：1h】', timerAt: null, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } }, expired: false, existing: true, descriptionFile: `C:/tasks/${addedName}/描述.md` },
      ] });
      if (url === '/api/scheduler/task-dirs') return ok({ dir: 'C:/tasks', added: true, folders: [timerName], found: 1, created: 1, updated: 0, tasks: [] });
      return ok({});
    }));
    const w = await mountTasks();
    await flushPromises();
    await w.find('.add-task-dir').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.url === '/api/scheduler/task-dirs' && c.method === 'POST')).toBe(false);
    expect(w.find('.dir-task-candidates').exists()).toBe(true);
    const rows = w.findAll('.dir-task-candidate');
    expect(rows.length).toBe(4);
    const boxes = rows.map((r) => r.find('input'));
    expect((boxes[0].element as HTMLInputElement).checked).toBe(true);
    expect((boxes[1].element as HTMLInputElement).checked).toBe(true);
    expect((boxes[2].element as HTMLInputElement).disabled).toBe(true);
    expect((boxes[2].element as HTMLInputElement).checked).toBe(false);
    expect((boxes[3].element as HTMLInputElement).disabled).toBe(false);
    expect((boxes[3].element as HTMLInputElement).checked).toBe(true);
    expect(rows[0].text()).toContain(timerName);
    expect(rows[0].text()).toContain('12-20');
    await boxes[1].setValue(false);
    await boxes[3].setValue(false);
    await w.find('.dir-task-confirm').trigger('click');
    await flushPromises();
    const addDir = calls.find((c) => c.url === '/api/scheduler/task-dirs' && c.method === 'POST');
    expect(addDir).toBeTruthy();
    expect(addDir!.body).toEqual({ dir: 'C:/tasks', folders: [timerName] });
    expect(w.find('.dir-task-modal').exists()).toBe(false);
    w.unmount();
  });

  it('新增任务目录中发现标准任务文件夹时展示勾选列表，不自动导入也不进入新建表单', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      calls.push({ url, method: init.method || 'GET' });
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (url === '/api/scheduler/pick-folder') return ok({ path: 'C:/proj' });
      if (url === '/api/scheduler/scan-task-dirs') return ok({ dir: 'C:/proj', found: 2, tasks: [
        { folder: 'C:/proj/巡检【Daily：0300】', folderName: '巡检【Daily：0300】', label: '巡检【Daily：0300】', kind: 'recurring', marker: '【Daily：0300】', timerAt: null, schedule: { mode: 'daily', daily: { at: '03:00', weekdays: [] } }, expired: false, existing: false, descriptionFile: 'C:/proj/巡检【Daily：0300】/描述.md' },
        { folder: 'C:/proj/已加【Every：1h】', folderName: '已加【Every：1h】', label: '已加【Every：1h】', kind: 'recurring', marker: '【Every：1h】', timerAt: null, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } }, expired: false, existing: true, descriptionFile: 'C:/proj/已加【Every：1h】/描述.md' },
      ] });
      return ok({});
    }));
    const w = await mountTasks();
    await flushPromises();
    await w.find('.create-ai').trigger('click');
    await flushPromises();
    expect(w.find('.dir-task-modal').exists()).toBe(true);
    expect(w.find('.dir-task-candidates').exists()).toBe(true);
    expect(w.findAll('.dir-task-candidate').length).toBe(2);
    expect(w.findAll('.dir-task-candidate input').map((x) => (x.element as HTMLInputElement).checked)).toEqual([true, true]);
    expect(w.find('.dir-task-field').exists()).toBe(false);
    expect(calls.some((c) => c.url === '/api/scheduler/task-dirs' && c.method === 'POST')).toBe(false);
    w.unmount();
  });

  it('编辑 AI 任务可按提示词 ID 或 Hash 加载对应版本', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (/^\/api\/scheduler\/tasks(\?|$)/.test(url)) return ok({ tasks: [{ id: 't1', name: 'ai', enabled: true, type: 'ai', ai: { source: 'prompt', prompt: 'current' }, promptHash: 'h2', schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } } }] });
      if (url === '/api/scheduler/summary') return ok({ total: 0, success: 0, failed: 0, running: 0, queued: 0, pending: 0 });
      if (String(url).startsWith('/api/scheduler/tasks/t1/prompts')) return ok({
        prompts: [
          { id: 2, taskId: 't1', prompt: 'current', hash: 'h2', createdAt: 200 },
          { id: 1, taskId: 't1', prompt: 'original', hash: 'h1', createdAt: 100 },
        ],
        activeId: 2,
      });
      return ok({});
    }));
    const w = await mountTasks();
    await flushPromises();
    await w.findAll('.row .acts button')[4].trigger('click');
    await flushPromises();
    const inputs = w.findAll('.prompt-refs input');
    expect(inputs.length).toBe(2);
    expect((inputs[0].element as HTMLInputElement).value).toBe('2');
    await inputs[0].setValue('1');
    await inputs[0].trigger('change');
    await flushPromises();
    expect(w.find('.modal .cm-content').text()).toContain('original');
    expect((inputs[0].element as HTMLInputElement).value).toBe('1');
  });

  it('URL 意图带 hideInput 时隐藏聊天左侧输入区', async () => {
    requestSchedulerPrompt('hello', false, true);
    const w = await mountTasks();
    await flushPromises();
    expect(w.find('.chat-body').classes()).toContain('hide-left');
    expect(w.find('.chat-left').exists()).toBe(true);
    clearSchedulerPrompt();
    w.unmount();
  });

  it('可在任务队列、定时任务与统计页签之间切换（任务队列为第一页签）', async () => {
    const w = mountC(SchedulerView, { props: { terminal: { on: () => () => {} } }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.jobs-view').exists()).toBe(true);
    await w.findAll('.main-tabs button')[1].trigger('click');
    await flushPromises();
    expect(w.find('.body').exists()).toBe(true);
    await w.findAll('.main-tabs button')[2].trigger('click');
    await flushPromises();
    expect(w.find('.jobs-stats').exists()).toBe(true);
    await w.findAll('.main-tabs button')[0].trigger('click');
    expect(w.find('.jobs-view').exists()).toBe(true);
  });
});
