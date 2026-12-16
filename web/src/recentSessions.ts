import type { LedgerSession } from './ledgerSessions';
import { sessionDisplayLabel } from './sessionName';

export interface LiveSessionLike {
  id: string;
  name?: string;
  kind?: string;
  cwd?: string;
  state?: string;
  createdAt?: number;
  lastActiveAt?: number;
  agentId?: string | null;
}

export interface RecentSession {
  id: string;
  name: string;
  kind?: string;
  cwd?: string;
  updatedAt: number;
  running: boolean;
  agentId?: string | null;
}

export interface RecentSessionNameContext {
  names?: Record<string, string>;
  messages?: { sessionId?: string; tabName?: string }[];
}

interface PickedSession {
  id: string;
  name: string;
  kind?: string;
  cwd?: string;
  createdAt?: number;
  updatedAt: number;
  running: boolean;
  agentId?: string | null;
}

// 合并会话账本与当前内存会话，按最近活动时间倒序取前 N 个。
// 名称与左侧「全部会话 → 分会话」保持一致：自定义页签名 > 消息页签名 > 账本名，再统一格式化日期。
export function pickRecentSessions(
  ledger: LedgerSession[],
  live: LiveSessionLike[],
  limit = 10,
  context: RecentSessionNameContext = {},
): RecentSession[] {
  const byId = new Map<string, PickedSession>();
  for (const s of ledger) {
    if (!s || !s.id) continue;
    byId.set(s.id, {
      id: s.id,
      name: s.name || s.id,
      kind: s.kind,
      cwd: s.cwd,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt ?? s.createdAt ?? 0,
      running: s.state === 'running',
      agentId: s.agentId ?? null,
    });
  }
  for (const s of live) {
    if (!s || !s.id) continue;
    const prev = byId.get(s.id);
    const at = Math.max(prev?.updatedAt ?? 0, s.lastActiveAt ?? s.createdAt ?? 0);
    byId.set(s.id, {
      id: s.id,
      name: s.name || prev?.name || s.id,
      kind: s.kind || prev?.kind,
      cwd: s.cwd || prev?.cwd,
      createdAt: prev?.createdAt ?? s.createdAt,
      updatedAt: at,
      running: s.state === 'running',
      agentId: s.agentId ?? prev?.agentId ?? null,
    });
  }
  const names = context.names || {};
  const msgNames = new Map<string, string>();
  for (const m of context.messages || []) {
    if (m && m.sessionId && typeof m.tabName === 'string' && m.tabName) msgNames.set(m.sessionId, m.tabName);
  }
  return [...byId.values()]
    .sort((a, b) => (b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit))
    .map((s) => {
      const custom = String(names[s.id] || '').trim();
      const base = custom || msgNames.get(s.id) || s.name || s.id;
      return {
        id: s.id,
        name: sessionDisplayLabel(base, { kind: s.kind, createdAt: s.createdAt }),
        kind: s.kind,
        cwd: s.cwd,
        updatedAt: s.updatedAt,
        running: s.running,
        agentId: s.agentId,
      };
    });
}
