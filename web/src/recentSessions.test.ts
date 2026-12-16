import { describe, it, expect } from 'vitest';
import { pickRecentSessions } from './recentSessions';

describe('pickRecentSessions', () => {
  it('合并账本与实时会话并按最近时间倒序取前 10 个', () => {
    const ledger = Array.from({ length: 8 }, (_, i) => ({
      id: `old${i}`,
      name: `Old ${i}`,
      projectId: null,
      state: i % 2 ? 'exited' as const : 'running' as const,
      updatedAt: 1000 + i,
    }));
    const live = [
      { id: 'live1', name: 'Live 1', state: 'running', lastActiveAt: 9000 },
      { id: 'live2', name: 'Live 2', state: 'running', lastActiveAt: 8000 },
      { id: 'live3', name: 'Live 3', state: 'running', lastActiveAt: 7000 },
      { id: 'old7', name: '', state: 'running', lastActiveAt: 5000 },
    ];
    const out = pickRecentSessions(ledger, live, 10);
    expect(out).toHaveLength(10);
    expect(out.slice(0, 3).map((s) => s.id)).toEqual(['live1', 'live2', 'live3']);
    expect(out[3]).toMatchObject({ id: 'old7', name: 'Old 7', updatedAt: 5000, running: true });
    expect(out.some((s) => s.id === 'old0')).toBe(false);
  });

  it('支持自定义上限并去重同 id', () => {
    const out = pickRecentSessions([
      { id: 'a', name: 'A', projectId: null, state: 'exited', createdAt: 10 },
      { id: 'a', name: 'A2', projectId: null, state: 'running', updatedAt: 20 },
    ], [], 1);
    expect(out).toEqual([{ id: 'a', name: 'A2', kind: undefined, cwd: undefined, updatedAt: 20, running: true, agentId: null }]);
  });

  it('展示名与左侧分会话一致：自定义名优先，其次消息页签名，并统一日期格式', () => {
    const out = pickRecentSessions([
      { id: 'a', name: '20261216_旧会话', projectId: null, state: 'exited', updatedAt: 100 },
      { id: 'b', name: '原始名', kind: 'agent', createdAt: new Date(2026, 11, 16).getTime(), projectId: null, state: 'running', updatedAt: 90 },
      { id: 'c', name: '20261215_普通会话', projectId: null, state: 'exited', updatedAt: 80 },
    ], [], 10, {
      names: { a: '自定义名' },
      messages: [{ sessionId: 'b', tabName: '历史会话名' }],
    });
    expect(out.map((s) => [s.id, s.name])).toEqual([
      ['a', '自定义名'],
      ['b', '历史会话名 2026-12-16'],
      ['c', '普通会话 2026-12-15'],
    ]);
  });
});
