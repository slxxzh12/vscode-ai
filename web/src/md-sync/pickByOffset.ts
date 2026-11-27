export type OffsetRange = { from: number; to: number };

// 半开区间包含；空范围（from===to）按点命中，兼容空单元格
export function containsOffset(r: OffsetRange, offset: number): boolean {
  if (r.to === r.from) return offset === r.from;
  return offset >= r.from && offset < r.to;
}

function readRange(el: Element): OffsetRange | null {
  const f = el.getAttribute('data-src-from');
  const t = el.getAttribute('data-src-to');
  if (f == null || t == null) return null;
  const from = Number(f);
  const to = Number(t);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return { from, to };
}

function depthOf(el: Element): number {
  let d = 0;
  for (let p = el.parentElement; p; p = p.parentElement) d++;
  return d;
}

// 在同一偏移命中多个元素时，取范围最小（最内层）的一个；范围相同则取 DOM 更深者。
export function pickDeepestByOffset(rootEl: ParentNode, offset: number): HTMLElement | null {
  const els = Array.from(rootEl.querySelectorAll<HTMLElement>('[data-src-from]'));
  let best: HTMLElement | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;
  let bestDepth = -1;
  for (const el of els) {
    const r = readRange(el);
    if (!r || !containsOffset(r, offset)) continue;
    const span = r.to - r.from;
    const depth = depthOf(el);
    if (span < bestSpan || (span === bestSpan && depth > bestDepth)) {
      best = el;
      bestSpan = span;
      bestDepth = depth;
    }
  }
  return best;
}
