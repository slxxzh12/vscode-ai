// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { ref } from 'vue';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { EMPTY_SNAPSHOT } from './types';
import { t } from '../i18n';

const h = vi.hoisted(() => {
  const chart = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
  return { chart, init: vi.fn(() => chart), use: vi.fn() };
});
vi.mock('echarts/core', () => ({ use: h.use, init: h.init }));
vi.mock('echarts/charts', () => ({ BarChart: {}, LineChart: {} }));
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {}, LegendComponent: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

import TokenStatsView from './TokenStatsView.vue';

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

const NOW = Date.now();
function dayStr(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const STATS = {
  totals: { messages: 2, chars: 9, sessions: 2, users: 1 },
  users: [{ userId: 'u1', userName: 'Alice', messages: 2, chars: 9, sessions: 2, firstTs: NOW - 5000, lastTs: NOW }],
  months: [],
  days: [],
  sessions: [
    { userId: 'u1', userName: 'Alice', projectId: 'p1', sessionId: 's_1', tabName: '登录修复', messages: 1, chars: 4, firstTs: NOW - 4000, lastTs: NOW - 1000 },
    { userId: 'u1', userName: 'Alice', projectId: 'p1', sessionId: '', tabName: '无id会话', messages: 1, chars: 5, firstTs: NOW - 5000, lastTs: NOW - 2000 },
  ],
  voidSessionDays: [
    { userId: 'u1', userName: 'Alice', day: dayStr(0), sessionId: 's_9', tabName: '本机会话A', projectId: 'p1', messages: 3, chars: 12 },
  ],
};

afterEach(() => { h.chart.setOption.mockClear(); h.init.mockClear(); vi.unstubAllGlobals(); });

describe('TokenStatsView 会话汇总', () => {
  it('点击有 sessionId 的行派发 df-open-session（无 id 的行不触发）', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/remote/users')) return ok({ items: [] });
      if (u.startsWith('/api/master/stats')) return ok({ stats: STATS });
      if (u.startsWith('/api/usage/peers')) return ok({ peers: {
        m2: { agent: 'opencode', days: 60, username: 'Bob2', host: '10.0.0.9', port: 22222, sessionRows: [
          { sessionId: 's_r1', tabName: '远端会话', projectId: 'p2', userName: 'Bob', messages: 3, chars: 7, lastTs: NOW - 500 },
        ] },
      } });
      if (u.startsWith('/api/usage/daily')) return ok({ daily: {} });
      return ok({});
    }));
    const events: any[] = [];
    const onOpen = (e: any) => events.push(e.detail);
    window.addEventListener('df-open-session', onOpen);

    const collab = { state: ref(EMPTY_SNAPSHOT), refresh: vi.fn(), removeMembers: vi.fn(), removeUsagePeers: vi.fn() } as any;
    const w = mountC(TokenStatsView, {
      props: { collab },
      global: { plugins: [ElementPlus], stubs: { MemberUsageTable: true, UsageTrendChart: true } },
    });
    await flushPromises();
    await flushPromises();

    const clickable = w.findAll('tr.clickable');
    expect(clickable.length).toBe(1);
    await clickable[0].trigger('click');
    expect(events.length).toBe(1);
    expect(events[0].sessionId).toBe('s_1');

    // 远端会话只展示、可带机器名，不可点击
    const rows = w.findAll('tr');
    const remote = rows.find((r) => r.text().includes('远端会话'));
    expect(remote).toBeTruthy();
    expect(remote!.text()).toContain('Bob2');
    expect(remote!.classes()).not.toContain('clickable');

    const links = w.findAll('.surl a');
    const hrefs = links.map((a) => String(a.attributes('href') || ''));
    expect(hrefs.some((h) => h.startsWith('http://127.0.0.1') && h.includes('sessionid=s_1'))).toBe(true);
    expect(hrefs).toContain('http://10.0.0.9:22222/?sessionid=s_r1');

    window.removeEventListener('df-open-session', onOpen);
    w.unmount();
  });
});

describe('TokenStatsView 多服务器', () => {
  it('加入多台服务器时顶部按服务器区分，下面展示选中服务器的 token 统计', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/master/stats')) return ok({ stats: STATS });
      if (u.startsWith('/api/usage/peers')) {
        calls.push(u);
        if (u.includes('masterId=srvA')) return ok({
          peers: { a1: { agent: '*', days: 1, machineId: 'a1', username: 'aliceA', input: 111, output: 1, receivedAt: NOW } },
          online: { a1: true },
          server: { id: 'srvA', name: '服务器A', host: '1.1.1.1', port: 22222 },
        });
        if (u.includes('masterId=srvB')) return ok({
          peers: { b1: { agent: '*', days: 1, machineId: 'b1', username: 'bobB', input: 222, output: 2, receivedAt: NOW } },
          online: { b1: true },
          server: { id: 'srvB', name: '服务器B', host: '2.2.2.2', port: 22222 },
        });
        return ok({ peers: {} });
      }
      if (u.startsWith('/api/usage/daily')) return ok({ daily: {} });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [] });
      return ok({});
    }));
    const me = { machineId: 'me', username: 'me', host: '10.0.0.1', port: 22222, publicKey: 'k' };
    const groupA = {
      id: 'srvA', name: 'srvA', serverName: '服务器A', hubId: 'srvA', createdAt: 1,
      members: [{ machineId: 'srvA', username: 'ownerA', host: '1.1.1.1', port: 22222, publicKey: 'ka' }, me],
    };
    const groupB = {
      id: 'srvB', name: 'srvB', serverName: '服务器B', hubId: 'srvB', createdAt: 2,
      members: [{ machineId: 'srvB', username: 'ownerB', host: '2.2.2.2', port: 22222, publicKey: 'kb' }, me],
    };
    const snap = { ...EMPTY_SNAPSHOT, identity: { ...EMPTY_SNAPSHOT.identity, machineId: 'me' }, groups: [groupA, groupB] as never };
    const collab = { state: ref(snap), refresh: vi.fn(), removeMembers: vi.fn(), removeUsagePeers: vi.fn() } as any;
    const w = mountC(TokenStatsView, {
      props: { collab },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    await flushPromises();

    const tabs = w.findAll('.srv-tab');
    expect(tabs.length).toBe(2);
    expect(tabs[0].text()).toContain('服务器A');
    expect(tabs[1].text()).toContain('服务器B');
    expect(w.find('.srvbar').text()).toContain('服务器A');
    expect(w.find('.srvbar').text()).toContain('1.1.1.1:22222');
    expect(w.text()).toContain('aliceA');
    expect(w.text()).not.toContain('bobB');
    expect(calls.some((u) => u.includes('masterId=srvA'))).toBe(true);

    await tabs[1].trigger('click');
    await flushPromises();
    expect(w.find('.srvbar').text()).toContain('服务器B');
    expect(w.find('.srvbar').text()).toContain('2.2.2.2:22222');
    expect(w.text()).toContain('bobB');
    expect(w.text()).not.toContain('aliceA');
    expect(calls.some((u) => u.includes('masterId=srvB'))).toBe(true);
    w.unmount();
  });
});

describe('TokenStatsView 消息统计（按天合并）', () => {
  it('合并 OpenCode 每日用量与黑洞输入，并按来源页签筛选', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/remote/users')) return ok({ items: [] });
      if (u.startsWith('/api/master/stats')) return ok({ stats: STATS });
      if (u.startsWith('/api/usage/peers')) return ok({ peers: {
        m2: { agent: 'opencode', days: 60, username: 'Bob2', host: '10.0.0.9', port: 22222, voidSessionDays: [
          { day: dayStr(0), sessionId: 'r_1', tabName: '远端输入', messages: 4, chars: 20 },
          { day: dayStr(-400), sessionId: 'r_old', tabName: '超范围', messages: 9, chars: 99 },
        ] },
      } });
      if (u.startsWith('/api/usage/daily')) return ok({ daily: {
        m1: { [dayStr(0)]: { messages: 5, chatMessages: 2 } },
        m2: { [dayStr(0)]: { messages: 1, chatMessages: 1 }, [dayStr(-400)]: { messages: 9 } },
      } });
      return ok({});
    }));
    const collab = { state: ref(EMPTY_SNAPSHOT), refresh: vi.fn(), removeMembers: vi.fn(), removeUsagePeers: vi.fn() } as any;
    const w = mountC(TokenStatsView, {
      props: { collab },
      global: { plugins: [ElementPlus], stubs: { MemberUsageTable: true, UsageTrendChart: true } },
    });
    await flushPromises();
    await flushPromises();

    const rowFor = (txt: string) => w.findAll('tr').find((r) => r.text().includes(txt));
    const dayRow = rowFor(dayStr(0));
    expect(dayRow).toBeTruthy();
    // 列：日期 | OpenCode消息(5+1=6) | 聊天(2+1=3) | 黑洞消息(3+4=7) | 黑洞字符(12+20=32)
    expect(dayRow!.findAll('td').map((c) => c.text())).toEqual([dayStr(0), '6', '3', '7', '32']);
    // 默认「全部」范围：更早的行也展示
    expect(rowFor(dayStr(-400))).toBeTruthy();
    // 切到「最近一个月」后，超出范围的行不展示
    const m1Btn = w.findAll('button').find((b) => b.text().trim() === t('master.range_1m'));
    expect(m1Btn).toBeTruthy();
    await m1Btn!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(rowFor(dayStr(-400))).toBeUndefined();

    // 切到「黑洞」页签：只剩 日期 + 黑洞消息 + 黑洞字符 三列
    const voidBtn = w.findAll('button').find((b) => b.text().trim() === t('master.source_void'));
    expect(voidBtn).toBeTruthy();
    await voidBtn!.trigger('click');
    await flushPromises();
    expect(rowFor(dayStr(0))!.findAll('td').map((c) => c.text())).toEqual([dayStr(0), '7', '32']);

    w.unmount();
  });

  it('默认展示所有 client 的消息与黑洞消息：本机用 days 兜底、远端用快照 daily', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      urls.push(u);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: false, expiresAt: null });
      if (u.startsWith('/api/remote/users')) return ok({ items: [] });
      if (u.startsWith('/api/master/stats')) return ok({ stats: {
        totals: { messages: 3, chars: 12, sessions: 1, users: 1 },
        users: [{ userId: 'u1', userName: 'Alice', messages: 3, chars: 12, sessions: 1, firstTs: NOW, lastTs: NOW }],
        months: [], sessions: [],
        days: [{ userId: 'u1', userName: 'Alice', day: dayStr(0), messages: 3, chars: 12 }],
        voidSessionDays: [],
      } });
      if (u.startsWith('/api/usage/peers')) return ok({
        peers: { m2: { agent: 'opencode', days: 60, username: 'Bob2', voidSessionDays: [
          { day: dayStr(0), sessionId: 'r_1', tabName: '远端输入', messages: 4, chars: 20 },
        ] } },
        daily: {
          m1: { [dayStr(0)]: { messages: 5, chatMessages: 2 } },
          m2: { [dayStr(0)]: { messages: 1, chatMessages: 1 } },
        },
      });
      if (u.startsWith('/api/usage/daily')) return ok({ daily: {} });
      return ok({});
    }));
    const collab = { state: ref(EMPTY_SNAPSHOT), refresh: vi.fn(), removeMembers: vi.fn(), removeUsagePeers: vi.fn() } as any;
    const w = mountC(TokenStatsView, {
      props: { collab },
      global: { plugins: [ElementPlus], stubs: { MemberUsageTable: true, UsageTrendChart: true } },
    });
    await flushPromises();
    await flushPromises();

    const row = w.findAll('tr').find((r) => r.text().includes(dayStr(0)));
    expect(row).toBeTruthy();
    expect(row!.findAll('td').map((c) => c.text())).toEqual([dayStr(0), '6', '3', '7', '32']);
    expect(urls.some((u) => u.startsWith('/api/usage/peers') && u.includes('days='))).toBe(true);
    w.unmount();
  });
});

describe('TokenStatsView 工作情况', () => {
  it('列出所有机器下发的工作流执行情况，成功项打钩', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: true, expiresAt: null });
      if (u.startsWith('/api/master/stats')) return ok({ stats: STATS });
      if (u.startsWith('/api/usage/peers')) return ok({ peers: {} });
      if (u.startsWith('/api/usage/daily')) return ok({ daily: {} });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [{
        id: 'wt1', name: 'flow.zip', createdAt: NOW, workflows: [{ id: '100_流程', label: '流程' }],
        targets: [
          { machineId: 'm1', label: 'alice@1.1.1.1:22222', username: 'alice', status: 'done', finishedAt: NOW },
          { machineId: 'm2', label: 'bob@2.2.2.2:22222', username: 'bob', status: 'offline', error: null },
        ],
      }] });
      return ok({});
    }));
    const collab = { state: ref(EMPTY_SNAPSHOT), refresh: vi.fn(), removeMembers: vi.fn(), removeUsagePeers: vi.fn() } as any;
    const w = mountC(TokenStatsView, {
      props: { collab },
      global: { plugins: [ElementPlus], stubs: { MemberUsageTable: true, UsageTrendChart: true } },
    });
    await flushPromises();
    await flushPromises();

    expect(w.text()).toContain(t('work_status.title'));
    const rows = w.findAll('tr');
    const doneRow = rows.find((r) => r.text().includes('alice'));
    expect(doneRow).toBeTruthy();
    expect(doneRow!.text()).toContain('流程');
    expect(doneRow!.text()).toContain('✓');
    expect(doneRow!.text()).toContain(t('wfpub.status_done'));
    const offlineRow = rows.find((r) => r.text().includes('bob'));
    expect(offlineRow).toBeTruthy();
    expect(offlineRow!.text()).toContain(t('wfpub.status_offline'));
    expect(offlineRow!.text()).not.toContain('✓');
    w.unmount();
  });
});
