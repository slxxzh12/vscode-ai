// Markdown 报表的通用小工具（表格转义、时间格式化）

export function mdCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  return s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

export function mdTable(headers: readonly string[], rows: ReadonlyArray<readonly unknown[]>): string {
  if (!headers.length) return '';
  const head = `| ${headers.map(mdCell).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}

function pad(n: number): string { return String(n).padStart(2, '0'); }

export function fmtDateTime(ts?: number): string {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function mdNum(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString() : '0';
}
