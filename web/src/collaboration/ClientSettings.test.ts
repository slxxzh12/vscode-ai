// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import ClientSettings from './ClientSettings.vue';
import { pendingSchedulerOpen, clearSchedulerOpen } from '../scheduler/schedulerIntent';

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

afterEach(() => { clearSchedulerOpen(); vi.unstubAllGlobals(); });

describe('ClientSettings', () => {
  it('已连接服务器展示服务器名称、地址并可修改 IP/端口重连', async () => {
    const joinedGroup = {
      id: 'g1', name: 'srv', serverName: '研发服务器', hubId: 'hub-1', createdAt: 1,
      members: [
        { machineId: 'hub-1', username: 'owner', employeeId: '', host: '192.168.54.142', port: 22222, publicKey: 'k2' },
        { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      ],
    };
    const snapshot = {
      identity: { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      group: null, groups: [joinedGroup], heartbeats: {}, skillsInbox: [], outbox: [], groupSkills: [],
    };
    const calls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('/api/collab/hub-address') && init?.method === 'POST') {
        calls.push({ url: u, body: JSON.parse(String(init.body || '{}')) });
        return ok({ code: 'joined', group: joinedGroup, user: { username: 'jwt-user', employeeId: 'E778' }, serverName: '研发服务器' });
      }
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/hub-status')) return ok({ online: true });
      if (u.startsWith('/api/collab/snapshot')) return ok(snapshot);
      return ok({});
    }));
    const w = mountC(ClientSettings, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain(t('master_mode.connected_server'));
    expect(w.text()).toContain('研发服务器');
    const hostInput = w.find('.addrinput');
    const portInput = w.find('.portinput');
    expect((hostInput.element as HTMLInputElement).value).toBe('192.168.54.142');
    expect((portInput.element as HTMLInputElement).value).toBe('22222');
    expect(w.find('.online-breath.on').exists()).toBe(true);
    await hostInput.setValue('10.0.0.9');
    await portInput.setValue('33333');
    const saveBtn = w.findAll('button').find((b) => b.text().trim() === t('master_mode.hub_address_save'));
    expect(saveBtn).toBeTruthy();
    await saveBtn!.trigger('click');
    await flushPromises();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ groupId: 'g1', host: '10.0.0.9', port: 33333 });
    expect(w.text()).toContain(t('master_mode.hub_address_saved'));
    w.unmount();
  });

  it('点击添加 Client 后粘贴邀请链接接入，展示从服务器获取的用户与服务器信息', async () => {
    const joinedGroup = {
      id: 'g1', name: 'srv', serverName: '研发服务器', hubId: 'hub-1', createdAt: 1,
      members: [
        { machineId: 'hub-1', username: 'owner', employeeId: '', host: '192.168.54.142', port: 22222, publicKey: 'k2' },
        { machineId: 'client-1', username: 'jwt-user', employeeId: 'E778', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      ],
    };
    const snapshot = {
      identity: { machineId: 'client-1', username: 'local', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      group: null,
      groups: [joinedGroup],
      heartbeats: {}, skillsInbox: [], outbox: [], groupSkills: [],
    };
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method || 'GET'} ${u}`);
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/join') && init?.method === 'POST') {
        return ok({ code: 'joined', group: joinedGroup, user: { username: 'jwt-user', employeeId: 'E778' }, serverName: '研发服务器' });
      }
      if (u.startsWith('/api/collab/hub-status')) return ok({ online: true });
      if (u.startsWith('/api/collab/snapshot')) return ok(snapshot);
      return ok({});
    }));
    const w = mountC(ClientSettings, { global: { plugins: [ElementPlus], stubs: { teleport: true } } });
    await flushPromises();
    await w.find('button[data-action="add-client"]').trigger('click');
    await flushPromises();
    await w.find('.joininput').setValue('http://192.168.54.142:22222/?access=tok');
    const joinBtn = w.findAll('button').find((b) => b.text().trim() === t('collab.join_link.join'));
    expect(joinBtn).toBeTruthy();
    await joinBtn!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls).toContain('POST /api/collab/join');
    expect(w.text()).toContain(t('collab.join_link.success'));
    const jwtId = w.find('[data-section="client-jwt-identity"]');
    expect(jwtId.exists()).toBe(true);
    expect(jwtId.text()).toContain('E778');
    expect(jwtId.text()).toContain('jwt-user');
    expect(w.text()).toContain('jwt-user');
    expect(w.text()).toContain('E778');
    expect(w.text()).toContain('研发服务器');
    expect(w.text()).toContain('192.168.54.142:22222');
    const askChk = w.find('.modaldlg .autochk input');
    expect(askChk.exists()).toBe(true);
    expect((askChk.element as HTMLInputElement).checked).toBe(false);
    w.unmount();
  });

  it('未开启自动执行时展示 Server 下发的工作流任务，可拒绝', async () => {
    const joinedGroup = {
      id: 'g1', name: 'srv', serverName: '研发服务', hubId: 'hub-1', createdAt: 1,
      members: [
        { machineId: 'hub-1', username: 'owner', employeeId: '', host: '192.168.54.142', port: 22222, publicKey: 'k2' },
        { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      ],
    };
    const snapshot = {
      identity: { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      group: null, groups: [joinedGroup], heartbeats: {}, skillsInbox: [], outbox: [], groupSkills: [],
    };
    const tasks = [{
      id: 'wt1', name: 'flow.zip', content: '待执行流程说明', createdAt: 1710000000000,
      workflows: [{ id: '100_流程', label: '流程' }],
    }];
    const rejected: string[] = [];
    const ran: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.includes('/api/collab/workflows/pending/') && u.endsWith('/run') && init?.method === 'POST') {
        ran.push(u);
        return ok({ code: 'ok' });
      }
      if (u.includes('/api/collab/workflows/pending/') && u.endsWith('/reject') && init?.method === 'POST') {
        rejected.push(u);
        tasks.length = 0;
        return ok({ code: 'ok' });
      }
      if (u.startsWith('/api/collab/workflows/pending')) return ok({ tasks: [...tasks] });
      if (u.startsWith('/api/collab/hub-status')) return ok({ online: true });
      if (u.startsWith('/api/collab/snapshot')) return ok(snapshot);
      return ok({});
    }));
    const w = mountC(ClientSettings, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const sec = w.find('[data-section="server-workflow-pending"]');
    expect(sec.exists()).toBe(true);
    expect(sec.text()).toContain('待执行流程说明');
    expect(sec.text()).toContain('流程');
    const runBtn = sec.find('[data-action="run-pending-workflow"]');
    expect(runBtn.exists()).toBe(true);
    expect(runBtn.text()).toBe(t('wfpend.run'));
    await runBtn.trigger('click');
    await flushPromises();
    expect(ran.some((u) => u.includes('/api/collab/workflows/pending/wt1/run'))).toBe(true);
    const btn = sec.find('[data-action="reject-pending-workflow"]');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toBe(t('wfpend.reject'));
    await btn.trigger('click');
    await flushPromises();
    expect(rejected.some((u) => u.includes('/api/collab/workflows/pending/wt1/reject'))).toBe(true);
    expect(w.find('[data-action="pending-workflow-item"]').exists()).toBe(false);
    w.unmount();
  });

  it('开启自动执行后仍展示已接收任务与执行状态，并可打开任务队列', async () => {
    const joinedGroup = {
      id: 'g1', name: 'srv', serverName: '研发服务', hubId: 'hub-1', createdAt: 1,
      members: [
        { machineId: 'hub-1', username: 'owner', employeeId: '', host: '192.168.54.142', port: 22222, publicKey: 'k2' },
        { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      ],
    };
    const snapshot = {
      identity: { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      group: null, groups: [joinedGroup], heartbeats: {}, skillsInbox: [], outbox: [], groupSkills: [],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: true });
      if (u.startsWith('/api/collab/workflows/pending')) return ok({ tasks: [] });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({
        tasks: [{
          id: 'wt1', groupId: 'g1', name: 'flow.zip', content: '自动执行流程', createdAt: 1710000000000,
          workflows: [{ id: '100_流程', label: '流程' }],
          targets: [{ machineId: 'client-1', local: true, status: 'running' }],
          schedulerJobs: [{ schedulerTaskId: 't_wf', jobId: 'j_wf', workflowId: '100_流程', status: 'running' }],
        }],
      });
      if (u.startsWith('/api/collab/hub-status')) return ok({ online: true });
      if (u.startsWith('/api/collab/snapshot')) return ok(snapshot);
      return ok({});
    }));
    const w = mountC(ClientSettings, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const sec = w.find('[data-section="server-workflow-pending"]');
    expect(sec.exists()).toBe(true);
    expect(sec.text()).toContain(t('wfpend.hint_auto'));
    expect(sec.text()).toContain(t('wfpend.received_title'));
    expect(sec.text()).toContain('自动执行流程');
    expect(sec.text()).toContain(t('wfpub.status_running'));
    const openBtn = sec.find('[data-action="open-received-workflow"]');
    expect(openBtn.exists()).toBe(true);
    await openBtn.trigger('click');
    expect(pendingSchedulerOpen.value).toEqual({ taskId: 't_wf', jobId: 'j_wf', selectOnly: true });
    w.unmount();
  });
});
