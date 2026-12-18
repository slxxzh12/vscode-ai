// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { ref } from 'vue';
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
      global: { stubs: { MemberUsageTable: true, UsageTrendChart: true } },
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

describe('TokenStatsView 工作流发布', () => {
  it('展示发布入口与各机器工作流任务状态', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: true, expiresAt: null });
      if (u.startsWith('/api/remote/users')) return ok({ items: [] });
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
      if (u.startsWith('/api/collab/workflows/publish') && init?.method === 'POST') return ok({ code: 'ok', task: { id: 'wt2', workflowIds: ['100_流程'] } });
      return ok({});
    }));
    const collab = { state: ref(EMPTY_SNAPSHOT), refresh: vi.fn(), removeMembers: vi.fn(), removeUsagePeers: vi.fn() } as any;
    const w = mountC(TokenStatsView, {
      props: { collab },
      global: { stubs: { MemberUsageTable: true, UsageTrendChart: true } },
    });
    await flushPromises();
    await flushPromises();

    const uploadBtn = w.findAll('button').find((b) => b.text().trim() === t('wfpub.upload'));
    expect(uploadBtn).toBeTruthy();
    const rows = w.findAll('tr');
    expect(rows.some((r) => r.text().includes('流程') && r.text().includes(t('wfpub.status_done')))).toBe(true);
    expect(rows.some((r) => r.text().includes('bob') && r.text().includes(t('wfpub.status_offline')))).toBe(true);

    const input = w.find('input[type="file"]');
    const file = new File(['zip'], 'new-flow.zip', { type: 'application/zip' });
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
    await input.trigger('change');
    await flushPromises();
    expect(w.text()).toContain(t('wfpub.published', { name: 'new-flow.zip', n: 1 }));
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
      global: { stubs: { MemberUsageTable: true, UsageTrendChart: true } },
    });
    await flushPromises();
    await flushPromises();

    const rowFor = (txt: string) => w.findAll('tr').find((r) => r.text().includes(txt));
    const dayRow = rowFor(dayStr(0));
    expect(dayRow).toBeTruthy();
    // 列：日期 | OpenCode消息(5+1=6) | 聊天(2+1=3) | 黑洞消息(3+4=7) | 黑洞字符(12+20=32)
    expect(dayRow!.findAll('td').map((c) => c.text())).toEqual([dayStr(0), '6', '3', '7', '32']);
    // 超出「最近一个月」范围的行不展示
    expect(rowFor(dayStr(-400))).toBeUndefined();

    // 切到「黑洞」页签：只剩 日期 + 黑洞消息 + 黑洞字符 三列
    const voidBtn = w.findAll('button').find((b) => b.text().trim() === t('master.source_void'));
    expect(voidBtn).toBeTruthy();
    await voidBtn!.trigger('click');
    await flushPromises();
    expect(rowFor(dayStr(0))!.findAll('td').map((c) => c.text())).toEqual([dayStr(0), '7', '32']);

    w.unmount();
  });
});
