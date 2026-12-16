import { rangeIntersectsNode, type OffsetRange } from './pickByOffset';

export interface InlineEditTarget {
  from: number;
  to: number;
  selectedText: string;
  exact: boolean;
}

export interface ProjectionAtom {
  srcFrom: number;
  srcTo: number;
  visFrom: number;
  visTo: number;
}

export interface MarkdownProjection {
  text: string;
  map: number[];
  atoms: ProjectionAtom[];
}

interface SeqChar {
  ch: string;
  idx: number;
}

const ESCAPABLE = /[!-/:-@[-`{-~]/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '\u00a9',
  reg: '\u00ae',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  times: '\u00d7',
  divide: '\u00f7',
};

function decodeEntity(match: string): string | null {
  if (match.startsWith('&#x') || match.startsWith('&#X')) {
    const code = Number.parseInt(match.slice(3, -1), 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
  }
  if (match.startsWith('&#')) {
    const code = Number.parseInt(match.slice(2, -1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
  }
  return NAMED_ENTITIES[match.slice(1, -1)] ?? null;
}

function pushRange(out: SeqChar[], src: string, from: number, to: number): void {
  for (let i = from; i < to; i++) out.push({ ch: src[i], idx: i });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 去掉块级标记（标题/列表/引用/代码围栏）并保留每个字符在原始块内的偏移。
function blockSeq(src: string): SeqChar[] {
  const out: SeqChar[] = [];
  let pos = 0;
  let fence: { char: string; len: number; indent: number } | null = null;
  while (pos < src.length) {
    const nl = src.indexOf('\n', pos);
    const lineEnd = nl < 0 ? src.length : nl;
    const line = src.slice(pos, lineEnd);
    const hasNl = nl >= 0;
    const lineOffset = pos;
    pos = hasNl ? nl + 1 : src.length;

    if (fence) {
      const closeRe = new RegExp(
        `^ {0,${fence.indent}}${escapeRegExp(fence.char)}{${fence.len},}\\s*$`,
      );
      if (closeRe.test(line)) {
        fence = null;
        continue;
      }
      let start = 0;
      while (start < line.length && start < fence.indent && line[start] === ' ') start++;
      pushRange(out, src, lineOffset + start, lineEnd);
      if (hasNl) out.push({ ch: '\n', idx: lineEnd });
      continue;
    }

    const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      fence = { char: open[2][0], len: open[2].length, indent: open[1].length };
      continue;
    }

    let start = 0;
    for (;;) {
      const q = /^ {0,3}> ?/.exec(line.slice(start));
      if (!q) break;
      start += q[0].length;
    }
    const lm = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(line.slice(start));
    if (lm) start += lm[0].length;
    const hm = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(line.slice(start));
    if (hm) start += hm[0].length;

    let end = lineEnd;
    if (hm) {
      const cm = /[ \t]+#+[ \t]*$/.exec(line.slice(start));
      if (cm) end = lineOffset + start + cm.index;
    }
    pushRange(out, src, lineOffset + start, end);
    if (hasNl) out.push({ ch: '\n', idx: lineEnd });
  }
  return out;
}

function findMatching(seq: SeqChar[], start: number, end: number, open: string, close: string): number {
  if (start >= end || seq[start].ch !== open) return -1;
  let depth = 0;
  for (let i = start; i < end; i++) {
    const ch = seq[i].ch;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function scanInline(
  seq: SeqChar[],
  from: number,
  end: number,
  out: SeqChar[],
  atoms: ProjectionAtom[],
): void {
  let i = from;
  while (i < end) {
    const s = seq[i];
    const ch = s.ch;

    if (ch === '\\' && i + 1 < end && ESCAPABLE.test(seq[i + 1].ch)) {
      const visFrom = out.length;
      out.push({ ch: seq[i + 1].ch, idx: seq[i + 1].idx });
      atoms.push({ srcFrom: s.idx, srcTo: seq[i + 1].idx + 1, visFrom, visTo: out.length });
      i += 2;
      continue;
    }

    if (ch === '`') {
      let run = 1;
      while (i + run < end && seq[i + run].ch === '`') run++;
      let close = -1;
      for (let j = i + run; j < end; j++) {
        if (seq[j].ch !== '`') continue;
        let cr = 1;
        while (j + cr < end && seq[j + cr].ch === '`') cr++;
        if (cr === run) {
          close = j;
          break;
        }
        j += cr - 1;
      }
      if (close >= 0) {
        const visFrom = out.length;
        let a = i + run;
        let b = close;
        const inner = seq.slice(a, b);
        if (
          b - a >= 2
          && seq[a].ch === ' '
          && seq[b - 1].ch === ' '
          && inner.some((x) => x.ch !== ' ')
        ) {
          a++;
          b--;
        }
        for (let k = a; k < b; k++) out.push(seq[k]);
        atoms.push({ srcFrom: s.idx, srcTo: seq[close + run - 1].idx + 1, visFrom, visTo: out.length });
        i = close + run;
        continue;
      }
      for (let k = 0; k < run; k++) out.push(seq[i + k]);
      i += run;
      continue;
    }

    if (ch === '!' && i + 1 < end && seq[i + 1].ch === '[') {
      const closeBracket = findMatching(seq, i + 1, end, '[', ']');
      if (closeBracket >= 0) {
        const after = closeBracket + 1;
        if (after < end && seq[after].ch === '(') {
          const cp = findMatching(seq, after, end, '(', ')');
          if (cp >= 0) {
            i = cp + 1;
            continue;
          }
        } else if (after < end && seq[after].ch === '[') {
          const cb = findMatching(seq, after, end, '[', ']');
          if (cb >= 0) {
            i = cb + 1;
            continue;
          }
        }
      }
    }

    if (ch === '[') {
      const closeBracket = findMatching(seq, i, end, '[', ']');
      if (closeBracket >= 0) {
        const after = closeBracket + 1;
        let destEnd = -1;
        if (after < end && seq[after].ch === '(') {
          const cp = findMatching(seq, after, end, '(', ')');
          if (cp >= 0) destEnd = cp + 1;
        } else if (after < end && seq[after].ch === '[') {
          const cb = findMatching(seq, after, end, '[', ']');
          if (cb >= 0) destEnd = cb + 1;
        }
        if (destEnd > 0) {
          const visFrom = out.length;
          scanInline(seq, i + 1, closeBracket, out, atoms);
          atoms.push({ srcFrom: s.idx, srcTo: seq[destEnd - 1].idx + 1, visFrom, visTo: out.length });
          i = destEnd;
          continue;
        }
      }
    }

    if (ch === '<') {
      let gt = -1;
      for (let j = i + 1; j < end; j++) {
        if (seq[j].ch === '>') {
          gt = j;
          break;
        }
        if (seq[j].ch === '\n') break;
      }
      if (gt > i + 1) {
        const inner = seq.slice(i + 1, gt).map((x) => x.ch).join('');
        const auto = /^(?:https?:\/\/|mailto:|[a-zA-Z][\w+.-]*:)/.test(inner)
          || /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(inner);
        if (auto) {
          const visFrom = out.length;
          for (let k = i + 1; k < gt; k++) out.push(seq[k]);
          atoms.push({ srcFrom: s.idx, srcTo: seq[gt].idx + 1, visFrom, visTo: out.length });
          i = gt + 1;
          continue;
        }
        if (/^\/?[a-zA-Z][^>]*$/.test(inner) || /^![^>]*$/.test(inner) || /^\?[^>]*$/.test(inner)) {
          i = gt + 1;
          continue;
        }
      }
      out.push(s);
      i++;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      let run = 1;
      while (i + run < end && seq[i + run].ch === ch) run++;
      if (ch === '~' && run < 2) {
        out.push(s);
        i++;
        continue;
      }
      let close = -1;
      for (let j = i + run; j < end; j++) {
        if (seq[j].ch === '\\') {
          j++;
          continue;
        }
        if (seq[j].ch !== ch) continue;
        let cr = 1;
        while (j + cr < end && seq[j + cr].ch === ch) cr++;
        if (cr === run) {
          close = j;
          break;
        }
        j += cr - 1;
      }
      if (close >= 0) {
        const visFrom = out.length;
        scanInline(seq, i + run, close, out, atoms);
        atoms.push({ srcFrom: s.idx, srcTo: seq[close + run - 1].idx + 1, visFrom, visTo: out.length });
        i = close + run;
        continue;
      }
      for (let k = 0; k < run; k++) out.push(seq[i + k]);
      i += run;
      continue;
    }

    if (ch === '&') {
      const rest = seq.slice(i, Math.min(end, i + 16)).map((x) => x.ch).join('');
      const m = /^&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/.exec(rest);
      if (m) {
        const decoded = decodeEntity(m[0]);
        if (decoded != null) {
          const visFrom = out.length;
          for (const d of decoded) out.push({ ch: d, idx: s.idx });
          atoms.push({ srcFrom: s.idx, srcTo: seq[i + m[0].length - 1].idx + 1, visFrom, visTo: out.length });
          i += m[0].length;
          continue;
        }
      }
    }

    out.push(s);
    i++;
  }
}

export function projectMarkdown(source: string): MarkdownProjection {
  const seq = blockSeq(source);
  const out: SeqChar[] = [];
  const atoms: ProjectionAtom[] = [];
  scanInline(seq, 0, seq.length, out, atoms);
  return {
    text: out.map((c) => c.ch).join(''),
    map: out.map((c) => c.idx),
    atoms,
  };
}

// 预览文本选区（相对块内可见文本的偏移）→ 块内源码范围；
// 命中行内语法元素时扩展到完整元素范围，避免替换后残留 Markdown 标记。
export function mapSelectionInBlock(
  source: string,
  renderedText: string,
  selStart: number,
  selEnd: number,
): OffsetRange | null {
  if (selStart < 0 || selEnd > renderedText.length || selStart >= selEnd) return null;
  const proj = projectMarkdown(source);
  if (proj.text !== renderedText) return null;
  const first = proj.map[selStart];
  const last = proj.map[selEnd - 1];
  if (first == null || last == null) return null;
  let from = Math.min(first, last);
  let to = Math.max(first, last) + 1;
  for (const atom of proj.atoms) {
    if (atom.visTo > selStart && atom.visFrom < selEnd) {
      from = Math.min(from, atom.srcFrom);
      to = Math.max(to, atom.srcTo);
    }
  }
  return { from, to };
}

function collectTextNodes(node: Node, out: Text[]): void {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 3) out.push(c as Text);
    else if (c.nodeType === 1) collectTextNodes(c, out);
  }
}

function readOwnerRange(el: Element): OffsetRange | null {
  const f = el.getAttribute('data-src-from');
  const t = el.getAttribute('data-src-to');
  if (f == null || t == null) return null;
  const from = Number(f);
  const to = Number(t);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return { from, to };
}

function ownerSelectionText(owner: HTMLElement, range: Range): { text: string; start: number; end: number } | null {
  const nodes: Text[] = [];
  collectTextNodes(owner, nodes);
  let text = '';
  let total = 0;
  let start = -1;
  let end = -1;
  for (const t of nodes) {
    const data = t.data || '';
    if (data && rangeIntersectsNode(range, t)) {
      let s = 0;
      let e = data.length;
      if (range.startContainer === t) s = Math.max(0, Math.min(data.length, range.startOffset));
      if (range.endContainer === t) e = Math.max(0, Math.min(data.length, range.endOffset));
      if (e > s) {
        if (start < 0) start = total + s;
        end = total + e;
      }
    }
    text += data;
    total += data.length;
  }
  if (start < 0 || end <= start) return null;
  return { text, start, end };
}

function trimEndOffset(text: string, from: number, to: number): number {
  let e = to;
  while (e > from && /\s/.test(text[e - 1])) e--;
  return e;
}

export interface EditableBlockSelection {
  element: HTMLElement;
  from: number;
  to: number;
  source: string;
}

function selectionOwners(root: HTMLElement, range: Range): Map<HTMLElement, OffsetRange> {
  const nodes: Text[] = [];
  collectTextNodes(root, nodes);
  const owners = new Map<HTMLElement, OffsetRange>();
  for (const t of nodes) {
    if (!t.data || !t.data.trim()) continue;
    if (!rangeIntersectsNode(range, t)) continue;
    const owner = (t.parentElement as HTMLElement | null)?.closest('[data-src-from]') as HTMLElement | null;
    if (!owner || !root.contains(owner)) continue;
    if (!owners.has(owner)) {
      const r = readOwnerRange(owner);
      if (r) owners.set(owner, r);
    }
  }
  return owners;
}

// 选中落在单个源码块内时返回该块元素与完整源码范围，供原地 contenteditable 编辑。
export function editableBlockFromSelection(
  root: HTMLElement,
  raw: string,
  sel: Selection | null,
): EditableBlockSelection | null {
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  if (sel.isCollapsed) {
    let node: Node | null = range.startContainer;
    if (node && node.nodeType !== 1) node = node.parentElement;
    const owner = (node as Element | null)?.closest?.('[data-src-from]') as HTMLElement | null;
    if (!owner || !root.contains(owner)) return null;
    const r = readOwnerRange(owner);
    if (!r) return null;
    const source = raw.slice(r.from, r.to).replace(/\s+$/, '');
    if (!source) return null;
    return { element: owner, from: r.from, to: r.from + source.length, source };
  }
  const selectedText = range.toString();
  if (!selectedText || !selectedText.trim()) return null;
  const owners = selectionOwners(root, range);
  if (owners.size !== 1) return null;
  const [element, r] = Array.from(owners.entries())[0];
  const source = raw.slice(r.from, r.to).replace(/\s+$/, '');
  if (!source) return null;
  return { element, from: r.from, to: r.from + source.length, source };
}

export function inlineEditTargetFromSelection(
  root: HTMLElement,
  raw: string,
  sel: Selection | null,
): InlineEditTarget | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const selectedText = range.toString();
  if (!selectedText || !selectedText.trim()) return null;

  const owners = selectionOwners(root, range);
  if (owners.size === 0) return null;

  if (owners.size > 1) {
    let from = Number.POSITIVE_INFINITY;
    let to = Number.NEGATIVE_INFINITY;
    for (const r of owners.values()) {
      if (r.from < from) from = r.from;
      if (r.to > to) to = r.to;
    }
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    const end = trimEndOffset(raw, from, to);
    if (end <= from) return null;
    return { from, to: end, selectedText, exact: false };
  }

  const [owner, rangeOfOwner] = Array.from(owners.entries())[0];
  const blockSource = raw.slice(rangeOfOwner.from, rangeOfOwner.to).replace(/\s+$/, '');
  if (!blockSource) return null;
  const blockTo = rangeOfOwner.from + blockSource.length;
  const fallback = (): InlineEditTarget => ({
    from: rangeOfOwner.from,
    to: blockTo,
    selectedText,
    exact: false,
  });

  if (selectedText.includes('\n')) return fallback();
  const ownerSel = ownerSelectionText(owner, range);
  if (!ownerSel || ownerSel.text.includes('\n')) return fallback();
  const mapped = mapSelectionInBlock(blockSource, ownerSel.text, ownerSel.start, ownerSel.end);
  if (!mapped) return fallback();
  const from = rangeOfOwner.from + mapped.from;
  const to = rangeOfOwner.from + mapped.to;
  if (to <= from) return fallback();
  return { from, to, selectedText, exact: true };
}
