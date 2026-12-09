// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { ref } from 'vue';
import { mountC } from '../test-utils';
import { EMPTY_SNAPSHOT } from './types';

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
const STATS = {
  totals: { messages: 2, chars: 9, sessions: 2, users: 1 },
  users: [{ userId: 'u1', userName: 'Alice', messages: 2, chars: 9, sessions: 2, firstTs: NOW - 5000, lastTs: NOW }],
  months: [],
  days: [],
  sessions: [
    { userId: 'u1', userName: 'Alice', projectId: 'p1', sessionId: 's_1', tabName: '登录修复', messages: 1, chars: 4, firstTs: NOW - 4000, lastTs: NOW - 1000 },
    { userId: 'u1', userName: 'Alice', projectId: 'p1', sessionId: '', tabName: '无id会话', messages: 1, chars: 5, firstTs: NOW - 5000, lastTs: NOW - 2000 },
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
