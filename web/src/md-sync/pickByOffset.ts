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

// 偏移未命中任何范围（例如两块之间的空白）时，取紧随其后的最近元素；都在前面则取最后一个。
export function pickNearestByOffset(rootEl: ParentNode, offset: number): HTMLElement | null {
  let after: HTMLElement | null = null;
  let afterFrom = Number.POSITIVE_INFINITY;
  let last: HTMLElement | null = null;
  let lastFrom = -1;
  for (const el of Array.from(rootEl.querySelectorAll<HTMLElement>('[data-src-from]'))) {
    const r = readRange(el);
    if (!r) continue;
    if (r.from >= offset && r.from < afterFrom) { after = el; afterFrom = r.from; }
    if (r.from >= lastFrom) { last = el; lastFrom = r.from; }
  }
  return after || last;
}

export function rangeIntersectsNode(range: Range, node: Node): boolean {
  try {
    if (typeof range.intersectsNode === 'function') return range.intersectsNode(node);
  } catch { /* fall through */ }
  try {
    const other = node.ownerDocument!.createRange();
    other.selectNodeContents(node);
    return range.compareBoundaryPoints(Range.END_TO_START, other) <= 0
      && range.compareBoundaryPoints(Range.START_TO_END, other) >= 0;
  } catch { return false; }
}

// 把预览里的文本选区映射为源码范围：取选区命中的文本节点最近的数据块/单元格，
// 合并多块时取最小起点到最大终点；返回 anchor 为首块元素。
export function sourceRangeFromSelection(
  rootEl: HTMLElement,
  sel: Selection,
): { from: number; to: number; el: HTMLElement } | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!rangeIntersectsNode(range, rootEl)) return null;
  const texts: Text[] = [];
  const collect = (node: Node) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) texts.push(c as Text);
      else if (c.nodeType === 1) collect(c);
    }
  };
  collect(rootEl);
  const hits = new Map<HTMLElement, OffsetRange>();
  for (const text of texts) {
    if (!text.data || !text.data.trim()) continue;
    if (!rangeIntersectsNode(range, text)) continue;
    const owner = (text.parentElement as HTMLElement | null)?.closest('[data-src-from]') as HTMLElement | null;
    if (!owner || !rootEl.contains(owner)) continue;
    const r = readRange(owner);
    if (r) hits.set(owner, r);
  }
  if (!hits.size) return null;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let anchor: HTMLElement | null = null;
  let anchorSpan = Number.POSITIVE_INFINITY;
  for (const [el, r] of hits) {
    const span = r.to - r.from;
    if (r.from < min || (r.from === min && span < anchorSpan)) {
      min = r.from;
      anchor = el;
      anchorSpan = span;
    }
    if (r.to > max) max = r.to;
  }
  if (!anchor || !Number.isFinite(min)) return null;
  return { from: min, to: Number.isFinite(max) && max > min ? max : min, el: anchor };
}
