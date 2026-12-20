// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import MasterModeView from './MasterModeView.vue';

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}
const NOW = Date.now();

afterEach(() => { vi.unstubAllGlobals(); });

describe('MasterModeView 工作流发布', () => {
  it('填写 workflow 内容并上传 zip 发布，展示各机器工作流任务状态', async () => {
    const publishBodies: RequestInit['body'][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: true, expiresAt: null });
      if (u.startsWith('/api/server-mode/state')) return ok({ enabled: true });
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [{
        id: 'wt1', name: 'flow.zip', content: '已有工作流内容', createdAt: NOW, workflows: [{ id: '100_流程', label: '流程' }],
        targets: [
          { machineId: 'm1', label: 'alice@1.1.1.1:22222', username: 'alice', status: 'done', finishedAt: NOW },
          { machineId: 'm2', label: 'bob@2.2.2.2:22222', username: 'bob', status: 'offline', error: null },
        ],
      }] });
      if (u.startsWith('/api/collab/workflows/publish') && init?.method === 'POST') {
        publishBodies.push(init.body);
        return ok({ code: 'ok', task: { id: 'wt2', workflowIds: ['100_流程'] } });
      }
      return ok({});
    }));
    const w = mountC(MasterModeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const uploadBtn = w.findAll('button').find((b) => b.text().trim() === t('wfpub.upload'));
    expect(uploadBtn).toBeTruthy();
    const rows = w.findAll('tr');
    expect(rows.some((r) => r.text().includes('流程') && r.text().includes(t('wfpub.status_done')))).toBe(true);
    expect(rows.some((r) => r.text().includes('bob') && r.text().includes(t('wfpub.status_offline')))).toBe(true);
    expect(rows.some((r) => r.text().includes('已有工作流内容'))).toBe(true);

    await uploadBtn!.trigger('click');
    await flushPromises();
    const input = w.find('input[type="file"]');
    const file = new File(['zip'], 'new-flow.zip', { type: 'application/zip' });
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
    await input.trigger('change');
    await flushPromises();
    expect(w.text()).toContain('new-flow.zip');
    publishBodies.length = 0;
    await w.find('textarea').setValue('workflow content');
    await w.findAll('button').find((b) => b.text().trim() === t('wfpub.confirm'))!.trigger('click');
    await flushPromises();
    expect(w.text()).toContain(t('wfpub.published', { name: 'new-flow.zip', n: 1 }));
    expect(publishBodies.length).toBe(1);
    const form = publishBodies[0] as FormData;
    expect(form.get('content')).toBe('workflow content');
    expect((form.get('file') as File).name).toBe('new-flow.zip');
    w.unmount();
  });

  it('只允许 zip 文件，非 zip 被拒绝且不发布', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false });
      if (u.startsWith('/api/server-mode/state')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [] });
      return ok({});
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountC(MasterModeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await w.findAll('button').find((b) => b.text().trim() === t('wfpub.upload'))!.trigger('click');
    await flushPromises();

    const input = w.find('input[type="file"]');
    const bad = new File(['text'], 'bad.txt', { type: 'text/plain' });
    Object.defineProperty(input.element, 'files', { value: [bad], configurable: true });
    await input.trigger('change');
    await flushPromises();
    expect(w.text()).toContain(t('wfpub.zip_only'));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/collab/workflows/publish'))).toBe(false);
    w.unmount();
  });
});

describe('MasterModeView Server 模式与远程访问开关分离', () => {
  it('Server 模式开关调用 /api/server-mode/*，远程访问开关调用 /api/remote/*，互不绑定', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method || 'GET'} ${u}`);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/remote/enable')) return ok({ enabled: true, expiresAt: NOW + 3600000 });
      if (u.startsWith('/api/server-mode/state')) return ok({ enabled: false });
      if (u.startsWith('/api/server-mode/enable')) return ok({ enabled: true });
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [] });
      return ok({});
    }));
    const w = mountC(MasterModeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const switches = w.findAllComponents({ name: 'ElSwitch' });
    const serverSwitch = switches.find((c) => c.props('modelValue') === false);
    expect(switches.length).toBeGreaterThanOrEqual(2);
    await switches[0].trigger('click');
    await flushPromises();
    expect(calls).toContain('POST /api/server-mode/enable');
    expect(calls.some((c) => c.includes('/api/remote/enable'))).toBe(false);
    expect(switches[0]).toBeTruthy();
    expect(serverSwitch).toBeTruthy();
    w.unmount();
  });

  it('Server 名称可编辑保存，Client 加入后展示服务器名称与 IP:端口', async () => {
    const calls: string[] = [];
    let nameBodies: string[] = [];
    const snapshot = {
      identity: { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
      group: null,
      groups: [{
        id: 'g1', name: 'srv', serverName: '研发服务器', hubId: 'hub-1', createdAt: 1,
        members: [
          { machineId: 'hub-1', username: 'owner', employeeId: '', host: '192.168.54.142', port: 22222, publicKey: 'k2' },
          { machineId: 'client-1', username: 'client', employeeId: '', host: '10.0.0.2', port: 22222, publicKey: 'k' },
        ],
      }],
      heartbeats: {}, skillsInbox: [], outbox: [], groupSkills: [],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method || 'GET'} ${u}`);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/server-mode/state')) return ok({ enabled: false, name: 'owner' });
      if (u.startsWith('/api/server-mode/name') && init?.method === 'POST') {
        nameBodies.push(String(init.body || ''));
        return ok({ ok: true, name: '新服务器名' });
      }
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [] });
      if (u.startsWith('/api/collab/snapshot')) return ok(snapshot);
      return ok({});
    }));
    const w = mountC(MasterModeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const nameInput = w.find('.nameinput');
    expect(nameInput.exists()).toBe(true);
    expect((nameInput.element as HTMLInputElement).value).toBe('owner');
    await nameInput.setValue('新服务器名');
    const saveBtn = w.findAll('button').find((b) => b.text().trim() === t('master_mode.server_name_save'));
    expect(saveBtn).toBeTruthy();
    await saveBtn!.trigger('click');
    await flushPromises();
    expect(calls).toContain('POST /api/server-mode/name');
    expect(JSON.parse(nameBodies[0])).toEqual({ name: '新服务器名' });

    expect(w.text()).toContain(t('master_mode.connected_server'));
    expect(w.text()).toContain('研发服务器');
    expect(w.text()).toContain('192.168.54.142:22222');
    w.unmount();
  });

  it('Client 接入成功后展示用户名、工号与服务器名称', async () => {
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
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/server-mode/state')) return ok({ enabled: false, name: 'owner' });
      if (u.startsWith('/api/server-mode/name')) return ok({ ok: true, name: 'owner' });
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [] });
      if (u.startsWith('/api/collab/join') && init?.method === 'POST') {
        return ok({ code: 'joined', group: joinedGroup, user: { username: 'jwt-user', employeeId: 'E778' }, serverName: '研发服务器' });
      }
      if (u.startsWith('/api/collab/snapshot')) return ok(snapshot);
      return ok({});
    }));
    const w = mountC(MasterModeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await w.find('.joininput').setValue('http://192.168.54.142:22222/?access=tok');
    const joinBtn = w.findAll('button').find((b) => b.text().trim() === t('collab.join_link.join'));
    expect(joinBtn).toBeTruthy();
    await joinBtn!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls).toContain('POST /api/collab/join');
    expect(w.text()).toContain(t('collab.join_link.success'));
    expect(w.text()).toContain('jwt-user');
    expect(w.text()).toContain('E778');
    expect(w.text()).toContain('研发服务器');
    expect(w.text()).toContain('192.168.54.142:22222');
    w.unmount();
  });
});
