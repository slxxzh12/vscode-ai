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
