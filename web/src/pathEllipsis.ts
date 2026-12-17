export interface PathEllipsisParts {
  head: string;
  tail: string;
}

// 将路径拆成「前面部分」与「最后一个路径段」：配合 CSS 让前面部分收缩出省略号，
// 尾部保持完整可见，形成「中间打点、前后都留着」的效果。
export function splitPathForEllipsis(p: string): PathEllipsisParts {
  const s = String(p || '');
  if (!s) return { head: '', tail: '' };
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (i < 0 || i === s.length - 1) return { head: s, tail: '' };
  return { head: s.slice(0, i), tail: s.slice(i) };
}
