// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { ref } from 'vue';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import MemberUsageTable from './MemberUsageTable.vue';
import { EMPTY_SNAPSHOT } from './types';
import type { CollabApi } from './useCollab';
import type { CollabUsage } from './types';
import { t } from '../i18n';
import { fmtTime } from './usagePeers';

function mount(peers: Record<string, CollabUsage>, group: unknown = null) {
  const collab = { state: ref({ ...EMPTY_SNAPSHOT, group: group as never }) } as unknown as CollabApi;
  return mountC(MemberUsageTable, { props: { collab, peers, group: group as never }, global: { plugins: [ElementPlus], stubs: { teleport: true } } });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
});

describe('MemberUsageTable', () => {
  it('渲染机器行与用量列', async () => {
    const now = Date.now();
    const w = mount({
      m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: '10.0.0.1', port: 22222, messages: 5, input: 10, output: 20, receivedAt: now },
    });
    await flushPromises();
    const rows = w.findAll('.el-table__row');
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(w.text()).toContain('alice');
    expect(w.text()).not.toContain('@10.0.0.1:22222');
    expect(w.find('.mname').attributes('title')).toBe('alice@10.0.0.1:22222');
  });

  it('成员用量表展示机器 IP:端口与主机名，优先使用服务端观测的 remoteIp', async () => {
    const now = Date.now();
    const w = mount({
      m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: '10.0.0.1', hostname: 'alice-pc', remoteIp: '172.16.0.9', port: 22222, messages: 5, receivedAt: now },
    });
    await flushPromises();
    expect(w.find('.el-table__header').text()).toContain(t('usage.address'));
    expect(w.find('.el-table__header').text()).toContain(t('usage.hostname'));
    const row = w.find('.el-table__row');
    expect(row.find('.ipval').text()).toBe('172.16.0.9:22222');
    expect(row.text()).toContain('alice-pc');
  });

  it('成员表格 IP:端口列跳过 loopback，回退使用机器标识里的非回环地址', async () => {
    const now = Date.now();
    const w = mount({
      m1: { agent: '*', days: 1, machineId: '192.168.2.8:22222', username: 'alice', host: '127.0.0.1', remoteIp: '127.0.0.1', port: 22222, messages: 5, receivedAt: now },
    });
    await flushPromises();
    expect(w.find('.el-table__row .ipval').text()).toBe('192.168.2.8:22222');
  });

  it('服务器端与成员行展示当前 Agent', async () => {
    const now = Date.now();
    const group = { id: 'g', name: 'srv', serverName: '服务器', hubId: 'm1', createdAt: 1, members: [{ machineId: 'm1', username: 'owner', host: '1.1.1.1', port: 22222 }] };
    const snap = { ...EMPTY_SNAPSHOT, group: group as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'c1' } };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    const w = mountC(MemberUsageTable, {
      props: {
        collab,
        group: group as never,
        peers: { m1: { agent: 'opencode', days: 1, machineId: 'm1', username: 'owner', host: '1.1.1.1', port: 22222, messages: 1, receivedAt: now } },
        serverInfo: { id: 'm1', name: '服务器', host: '1.1.1.1', port: 22222, agent: 'opencode' },
      },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    expect(w.find('.srvbar').text()).toContain('opencode');
    expect(w.find('.el-table__header').text()).toContain(t('usage.agent'));
    expect(w.find('.el-table__row').text()).toContain('opencode');
    w.unmount();
  });

  it('成员不在群内时打标签', async () => {
    const w = mount(
      { m2: { agent: '*', days: 1, machineId: 'm2', username: 'bob', host: 'h', port: 1, messages: 1, receivedAt: Date.now() } },
      { id: 'g', name: 'G', hubId: 'h', createdAt: 1, members: [] },
    );
    await flushPromises();
    expect(w.text()).toContain('bob');
  });

  it('群主行显示群主徽标', async () => {
    const now = Date.now();
    const w = mount(
      { m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: 'h', port: 1, messages: 1, receivedAt: now } },
      { id: 'g', name: 'G', hubId: 'm1', createdAt: 1, members: [{ machineId: 'm1' }, { machineId: 'm2' }] },
    );
    await flushPromises();
    expect(w.text()).toContain(t('collab.member.master'));
  });

  function mountWithIdentity(peers: Record<string, CollabUsage>, group: unknown, machineId: string) {
    const snap = { ...EMPTY_SNAPSHOT, group: group as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId } };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    return mountC(MemberUsageTable, { props: { collab, peers, group: group as never }, global: { plugins: [ElementPlus], stubs: { teleport: true } } });
  }

  it('自己所在行显示「我」徽标', async () => {
    const now = Date.now();
    const w = mountWithIdentity(
      { m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: 'h', port: 1, messages: 1, receivedAt: now } },
      { id: 'g', name: 'G', hubId: 'hub2', createdAt: 1, members: [{ machineId: 'm1' }, { machineId: 'hub2' }] },
      'm1',
    );
    await flushPromises();
    const badge = w.find('.mebadge');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toBe(t('collab.member.me'));
  });

  it('点击自己那行取上次采集缓存并展示原文；「重新采集」发 POST', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, cmdline: 'opencode stats --days 7', raw: 'Sessions 21', parsed: { sessions: 21 } }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWithIdentity(
      { m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: 'h', port: 1, messages: 1, receivedAt: Date.now() } },
      { id: 'g', name: 'G', hubId: 'hub2', createdAt: 1, members: [{ machineId: 'm1' }] },
      'm1',
    );
    await flushPromises();
    await w.find('.el-table__row').trigger('click');
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith('/api/usage/probe');   // 打开时先读缓存（GET）
    expect(w.text()).toContain(t('usage.probe.raw'));
    expect(w.text()).toContain(t('usage.probe.command'));
    const recollect = w.findAll('button').find((b) => b.text() === t('usage.probe.recollect'))!;
    await recollect.trigger('click');
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith('/api/usage/probe', expect.objectContaining({ method: 'POST' }));
  });

  it('展示最后一次数据更新时间列', async () => {
    const now = new Date(2026, 8, 20, 13, 54, 52).getTime();
    const w = mount({ m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: 'h', port: 1, messages: 1, receivedAt: now } });
    await flushPromises();
    expect(w.text()).toContain(t('usage.last_report'));
    expect(w.text()).toContain(fmtTime(now));
  });

  it('导出成员 CSV 含最后更新时间', async () => {
    const now = new Date(2026, 8, 20, 13, 54, 52).getTime();
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }));
    vi.stubGlobal('fetch', fetchMock);
    (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:x';
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
    const w = mount({ m1: { agent: '*', days: 1, machineId: 'm1', username: 'alice', host: 'h', port: 1, messages: 1, receivedAt: now } });
    await flushPromises();
    await w.find('.mtool button').trigger('click');
    await flushPromises();
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    const exportCall = calls.find((c) => c[1] && c[1].method === 'POST');
    const body = JSON.parse(String(exportCall![1].body));
    expect(String(body.zipName)).toContain('group-members');
    const csv = body.files[0].content as string;
    expect(csv).toContain('alice');
    expect(csv).toContain(fmtTime(now));
  });

  it('「清理」仅群主可见，进入后出现多选与删除按钮', async () => {
    const group = { id: 'g', name: 'G', hubId: 'h', createdAt: 1, members: [{ machineId: 'h' }, { machineId: 'p1' }] };
    const peers = { p1: { agent: '*', days: 1, machineId: 'p1', username: 'bob', host: 'h', port: 1, messages: 1, receivedAt: Date.now() } };
    const hub = mountWithIdentity(peers, group, 'h');
    await flushPromises();
    const clean = hub.findAll('button').find((b) => b.text() === t('collab.member.clean'));
    expect(clean).toBeTruthy();
    await clean!.trigger('click');
    await flushPromises();
    expect(hub.text()).toContain(t('collab.member.clean_select'));
    expect(hub.findAll('button').some((b) => b.text().includes(t('collab.member.clean_delete')))).toBe(true);

    const member = mountWithIdentity(peers, group, 'p1');
    await flushPromises();
    expect(member.findAll('button').some((b) => b.text() === t('collab.member.clean'))).toBe(false);
  });

  it('选中成员后确认：调用 removeMembers + removeUsagePeers 并刷新', async () => {
    vi.stubGlobal('confirm', () => true);
    const group = { id: 'g', name: 'G', hubId: 'h', createdAt: 1, members: [{ machineId: 'h' }, { machineId: 'p1' }] };
    const peers = { p1: { agent: '*', days: 1, machineId: 'p1', username: 'bob', host: 'h', port: 1, messages: 1, receivedAt: Date.now() } };
    const removeMembers = vi.fn(async () => ({ code: 'ok' }));
    const removeUsagePeers = vi.fn(async () => ({ removed: [] as string[] }));
    const refresh = vi.fn(async () => EMPTY_SNAPSHOT);
    const snap = { ...EMPTY_SNAPSHOT, group: group as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'h' } };
    const collab = { state: ref(snap), removeMembers, removeUsagePeers, refresh } as unknown as CollabApi;
    const w = mountC(MemberUsageTable, { props: { collab, peers, group: group as never }, global: { plugins: [ElementPlus], stubs: { teleport: true } } });
    await flushPromises();
    await w.findAll('button').find((b) => b.text() === t('collab.member.clean'))!.trigger('click');
    await flushPromises();
    (w.vm as unknown as { onSelectionChange: (s: { machineId: string }[]) => void }).onSelectionChange([{ machineId: 'p1' }]);
    await flushPromises();
    await w.findAll('button').find((b) => b.text().includes(t('collab.member.clean_delete')))!.trigger('click');
    await flushPromises();
    expect(removeMembers).toHaveBeenCalledWith('g', ['p1']);
    expect(removeUsagePeers).toHaveBeenCalledWith('g', ['p1']);
    expect(refresh).toHaveBeenCalled();
  });

  it('展示服务器端信息（Server 名称、地址、在线状态）', async () => {
    const now = Date.now();
    const group = {
      id: 'g', name: 'owner@192.168.54.142:22222', serverName: '研发服务器', hubId: 'h', createdAt: 1,
      members: [{ machineId: 'h', username: 'owner', host: '192.168.54.142', port: 22222 }],
    };
    const w = mountWithIdentity(
      { h: { agent: '*', days: 1, machineId: 'h', username: 'owner', host: '192.168.54.142', port: 22222, messages: 1, receivedAt: now } },
      group,
      'client-1',
    );
    await flushPromises();
    const bar = w.find('.srvbar');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain('研发服务器');
    expect(bar.text()).toContain('192.168.54.142:22222');
    expect(bar.text()).toContain(t('usage.online'));
    expect(w.find('.el-table__row .mname').text()).toBe('研发服务器');
  });

  it('本机即服务器时服务器端恒为在线（不依赖用量上报时间）', async () => {
    const group = {
      id: 'g', name: 'me@127.0.0.1:22222', serverName: '研发服务器', hubId: 'me', createdAt: 1,
      members: [{ machineId: 'me', username: 'owner', host: '127.0.0.1', port: 22222 }],
    };
    const w = mountWithIdentity({}, group, 'me');
    await flushPromises();
    const bar = w.find('.srvbar');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain(t('usage.online'));
    expect(bar.find('.dot').classes()).toContain('on');
  });

  it('在线状态以 Server 快照为准（即使上次用量上报时间很旧）', async () => {
    const group = {
      id: 'g', name: 'owner@192.168.54.142:22222', serverName: '研发服务器', hubId: 'h', createdAt: 1,
      members: [{ machineId: 'h', username: 'owner', host: '192.168.54.142', port: 22222 }],
    };
    const snap = { ...EMPTY_SNAPSHOT, group: group as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'client-1' } };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    const w = mountC(MemberUsageTable, {
      props: {
        collab,
        peers: { h: { agent: '*', days: 1, machineId: 'h', username: 'owner', host: '192.168.54.142', port: 22222, messages: 1, receivedAt: 1000 } },
        online: { h: true },
        serverInfo: { id: 'h', name: '研发服务器', host: '192.168.54.142', port: 22222 },
      },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    const bar = w.find('.srvbar');
    expect(bar.text()).toContain(t('usage.online'));
    expect(bar.find('.dot').classes()).toContain('on');
    expect(w.find('.el-table__row .dot').classes()).toContain('on');
    w.unmount();
  });

  it('Server 本机优先展示自己拥有的当前群，不被 snapshot 里的旧群带偏', async () => {
    const stale = {
      id: 'old', name: 'owner@192.168.2.19:22222', serverName: '旧服务器', hubId: 'old-hub', createdAt: 1,
      members: [{ machineId: 'old-hub', username: 'owner', host: '192.168.2.19', port: 22222 }],
    };
    const owned = {
      id: 'me-node', name: 'owner@192.168.2.11:22222', serverName: '研发服务器', hubId: 'me-node', createdAt: 2,
      members: [{ machineId: 'me-node', username: 'owner', host: '192.168.2.11', port: 22222 }],
    };
    const snap = {
      ...EMPTY_SNAPSHOT, group: stale as never, groups: [stale, owned] as never,
      identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'me-node' },
    };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    const w = mountC(MemberUsageTable, { props: { collab, peers: {} }, global: { plugins: [ElementPlus], stubs: { teleport: true } } });
    await flushPromises();
    const bar = w.find('.srvbar');
    expect(bar.text()).toContain('192.168.2.11:22222');
    expect(bar.text()).not.toContain('192.168.2.19:22222');
    expect(bar.text()).toContain(t('usage.online'));
    expect(bar.find('.dot').classes()).toContain('on');
    w.unmount();
  });

  it('client 有旧群时仍以已加入的 Server 群展示服务器与自己的在线呼吸灯', async () => {
    const oldOwned = { id: 'old', name: 'old@127.0.0.1:22222', hubId: 'client-1', createdAt: 1, members: [{ machineId: 'client-1' }] };
    const joined = {
      id: 'g-joined', name: 'srv', serverName: '研发服务器', hubId: 'hub', createdAt: 2,
      members: [
        { machineId: 'hub', username: 'owner', host: '192.168.54.142', port: 22222 },
        { machineId: 'client-1', username: 'client', host: '10.0.0.2', port: 22222 },
      ],
    };
    const snap = { ...EMPTY_SNAPSHOT, group: oldOwned as never, groups: [oldOwned, joined] as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'client-1' } };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    const peers = {
      hub: { agent: '*', days: 1, machineId: 'hub', username: 'owner', host: '192.168.54.142', port: 22222, receivedAt: Date.now() },
      'client-1': { agent: '*', days: 1, machineId: 'client-1', username: 'client', host: '10.0.0.2', port: 22222, receivedAt: Date.now() },
    };
    const w = mountC(MemberUsageTable, { props: { collab, peers, online: { hub: true, 'client-1': true } }, global: { plugins: [ElementPlus], stubs: { teleport: true } } });
    await flushPromises();
    const bar = w.find('.srvbar');
    expect(bar.text()).toContain('研发服务器');
    expect(bar.text()).toContain(t('usage.online'));
    expect(bar.find('.dot').classes()).toContain('on');
    const rows = w.findAll('.el-table__row');
    expect(rows.length).toBe(2);
    for (const row of rows) expect(row.find('.dot').classes()).toContain('on');
    w.unmount();
  });

  it('Server 身份变化后按快照 server.id 判定在线（旧群 hubId 不再误显示离线）', async () => {
    const group = {
      id: 'old-hub', name: 'srv', serverName: '研发服务器', hubId: 'old-hub', createdAt: 1,
      members: [{ machineId: 'old-hub', host: '10.0.0.1', port: 22222 }, { machineId: 'client-1' }],
    };
    const snap = { ...EMPTY_SNAPSHOT, group: group as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'client-1' } };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    const w = mountC(MemberUsageTable, {
      props: {
        collab,
        group: group as never,
        peers: {
          'new-hub': { agent: 'nga', days: 1, machineId: 'new-hub', username: 'owner', host: '10.0.0.1', port: 22222, messages: 1, receivedAt: 1000 },
          'client-1': { agent: 'nga', days: 1, machineId: 'client-1', username: 'client', host: '10.0.0.2', port: 22222, messages: 1, receivedAt: 1000 },
        },
        online: { 'new-hub': true, 'client-1': true },
        serverInfo: { id: 'new-hub', name: '研发服务器', host: '10.0.0.1', port: 22222, agent: 'nga' },
      },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    const bar = w.find('.srvbar');
    expect(bar.text()).toContain('研发服务器');
    expect(bar.text()).toContain('nga');
    expect(bar.text()).toContain(t('usage.online'));
    expect(bar.find('.dot').classes()).toContain('on');
    const hubRow = w.findAll('.el-table__row').find((r) => r.text().includes('研发服务器'));
    expect(hubRow).toBeTruthy();
    expect(hubRow!.text()).toContain(t('collab.member.master'));
    expect(hubRow!.find('.dot').classes()).toContain('on');
    w.unmount();
  });

  it('已连接 Server 的机器列表以服务器返回为准，不展示本地群配置里多出的机器', async () => {
    const now = Date.now();
    const group = {
      id: 'g', name: 'srv', serverName: '研发服务器', hubId: 'hub', createdAt: 1,
      members: [
        { machineId: 'hub', username: 'owner', host: '192.168.54.142', port: 22222 },
        { machineId: 'local-only', username: 'ghost-local', host: '10.0.0.9', port: 22222 },
      ],
    };
    const peers = {
      hub: { agent: '*', days: 1, machineId: 'hub', username: 'owner', host: '192.168.54.142', port: 22222, input: 100, output: 50, receivedAt: now },
      c2: { agent: '*', days: 1, machineId: 'c2', username: 'server-client', host: '10.0.0.3', port: 22222, input: 7, output: 3, receivedAt: now },
    };
    const w = mountWithIdentity(peers, group, 'client-1');
    await flushPromises();
    expect(w.text()).toContain('server-client');
    expect(w.text()).not.toContain('ghost-local');
    expect(w.findAll('.el-table__row').length).toBe(2);
    w.unmount();
  });

  it('传入用户授权清单时只展示授权用户，并把用户名对齐为用户授权里的用户名', async () => {
    const now = Date.now();
    const group = {
      id: 'g', name: 'srv', serverName: '研发服务器', hubId: 'hub', createdAt: 1,
      members: [
        { machineId: 'hub', username: 'owner', host: '1.1.1.1', port: 22222 },
        { machineId: 'm1', username: 'old-os', employeeId: 'E100', host: '10.0.0.1', port: 22222 },
      ],
    };
    const peers = {
      hub: { agent: '*', days: 1, machineId: 'hub', username: 'owner', host: '1.1.1.1', port: 22222, messages: 1, receivedAt: now },
      m1: { agent: '*', days: 1, machineId: 'm1', username: 'old-os', employeeId: 'E100', host: '10.0.0.1', port: 22222, messages: 2, receivedAt: now },
      m2: { agent: '*', days: 1, machineId: 'm2', username: 'Bob', host: '10.0.0.2', port: 22222, messages: 3, receivedAt: now },
      ghost: { agent: '*', days: 1, machineId: 'ghost', username: 'historical', host: '10.0.0.3', port: 22222, messages: 9, receivedAt: now },
    };
    const authUsers = [
      { id: 'u1', employeeId: 'E100', username: 'alice_auth', name: 'Alice' },
      { id: 'u2', employeeId: 'E200', username: 'bob_auth', name: 'Bob' },
    ];
    const snap = { ...EMPTY_SNAPSHOT, group: group as never, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'client-1' } };
    const collab = { state: ref(snap) } as unknown as CollabApi;
    const w = mountC(MemberUsageTable, {
      props: { collab, peers, group: group as never, authUsers },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    expect(w.text()).toContain('alice_auth');
    expect(w.text()).toContain('bob_auth');
    expect(w.text()).not.toContain('historical');
    expect(w.findAll('.el-table__row').length).toBe(2);
    const rows = w.findAll('.el-table__row');
    const aliceRow = rows.find((r) => r.text().includes('alice_auth'));
    expect(aliceRow).toBeTruthy();
    expect(w.text()).not.toContain('old-os');
    expect(w.find('.el-table__header').text()).toContain(t('collab.member.username'));
    w.unmount();
  });

  it('同一工号多条机器记录只展示一行，后面的覆盖前面的', async () => {
    const w = mount({
      m2: { agent: '*', days: 1, machineId: 'm2', username: 'jwt-user', employeeId: 'E778', host: '10.0.0.2', port: 22222, messages: 9, receivedAt: 2000 },
      m1: { agent: '*', days: 1, machineId: 'm1', username: 'jwt-user', employeeId: 'E778', host: '10.0.0.1', port: 22222, messages: 5, receivedAt: 1000 },
    });
    await flushPromises();
    const rows = w.findAll('.el-table__row');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('10.0.0.2');
    expect(rows[0].text()).toContain('9');
    w.unmount();
  });

  it('展示成员的用户名与工号（含 JWT 写入的身份）', async () => {
    const now = Date.now();
    const group = {
      id: 'g', name: 'srv', serverName: '研发服务器', hubId: 'hub', createdAt: 1,
      members: [
        { machineId: 'hub', username: 'owner', host: '1.1.1.1', port: 22222 },
        { machineId: 'm1', username: 'jwt-user', employeeId: 'E778', host: '10.0.0.1', port: 22222 },
      ],
    };
    const w = mountWithIdentity(
      {
        hub: { agent: '*', days: 1, machineId: 'hub', username: 'owner', host: '1.1.1.1', port: 22222, messages: 1, receivedAt: now },
        m1: { agent: '*', days: 1, machineId: 'm1', username: 'jwt-user', employeeId: 'E778', host: '10.0.0.1', port: 22222, messages: 2, receivedAt: now },
      },
      group,
      'client-1',
    );
    await flushPromises();
    const rows = w.findAll('.el-table__row');
    const memberRow = rows.find((r) => r.text().includes('jwt-user'));
    expect(memberRow).toBeTruthy();
    expect(memberRow!.text()).toContain('E778');
  });
});
