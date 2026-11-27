// 新建 Agent 时的会话名：在最前面拼紧凑日期（YYYYMMDD_名字，用下划线连接）。
export function compactDate(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

export function withDatePrefix(name: string, d: Date = new Date()): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  return `${compactDate(d)}_${trimmed}`;
}
