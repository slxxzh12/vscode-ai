// 新建 Agent 时的会话名：在最前面拼紧凑日期（YYYYMMDD_名字，用下划线连接）。
export function compactDate(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

export function withDateSuffix(name: string, d: Date = new Date()): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  return `${trimmed}_${compactDate(d)}`;
}

const LEADING_DATE_RE = /^(\d{4})(\d{2})(\d{2})[_\-\s]+(\S.*)$/;
// 兼容历史数据：早期版本把 Agent 会话默认前缀 ◈ 误写成了 ?，展示时纠正回来；
// 同时兼容带日期前缀的旧会话名（YYYYMMDD_? 名称）。
const CORRUPT_AGENT_PREFIX_RE = /^((?:\d{8}[_\-\s]+)?)\?\s+/;

export function normalizeSessionLabel(name: string): string {
  return String(name || '').replace(CORRUPT_AGENT_PREFIX_RE, '$1◈ ');
}

// 把名字开头的紧凑日期（YYYYMMDD_）拆出来，供展示层把日期挪到末尾。
export function splitLeadingDate(name: string): { name: string; date: string | null } {
  const trimmed = (name || '').trim();
  const m = LEADING_DATE_RE.exec(trimmed);
  if (!m) return { name: trimmed, date: null };
  const rest = m[4].trim();
  if (!rest) return { name: trimmed, date: null };
  return { name: rest, date: `${m[1]}${m[2]}${m[3]}` };
}

// 展示用：名字开头的日期挪到末尾（名字_YYYYMMDD），没有前缀则原样返回。
export function moveDateToEnd(name: string): string {
  const { name: rest, date } = splitLeadingDate(name);
  return date ? `${rest}_${date}` : rest;
}

function fmtDay(ts: number): string {
  const d = new Date(ts);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 会话展示名：开头的紧凑日期挪到末尾；agent 会话补创建日期，避免与同名会话混淆。
export function sessionDisplayLabel(base: string, extra?: { kind?: string; createdAt?: number } | null): string {
  const normalized = moveDateToEnd(normalizeSessionLabel(base));
  const trailing = /_(\d{8})$/.exec(normalized);
  const nameText = trailing ? normalized.slice(0, -(trailing[1].length + 1)) : normalized;
  const compactDate = trailing ? `${trailing[1].slice(0, 4)}-${trailing[1].slice(4, 6)}-${trailing[1].slice(6, 8)}` : null;
  const tailDate = extra?.kind === 'agent' && extra.createdAt ? fmtDay(extra.createdAt) : compactDate;
  return tailDate ? `${nameText} ${tailDate}` : nameText;
}
