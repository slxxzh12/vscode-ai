// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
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
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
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
