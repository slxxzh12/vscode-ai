export interface SelectionPoint {
  x: number;
  y: number;
}

export interface SelectionRange {
  start: SelectionPoint;
  end: SelectionPoint;
}

export interface PaneGutter {
  mainEnd: number;
  sidebarStart: number;
}

export interface CopyRowSpan {
  row: number;
  from: number;
  to?: number;
}

export interface DisplayRowSpan {
  row: number;
  from: number;
  to: number;
}

export interface CopyRowText {
  text: string;
  isWrapped?: boolean;
}

// 复制文本按行输出：默认不按 isWrapped 合并，避免 TUI 满宽绘制导致多行被拼成一行；
// 空白行（含仅空格/nbsp 的行）一律丢弃，避免 TUI 布局填充行混入复制内容。
export function joinCopyRows(rows: CopyRowText[], eol = '\n', mergeWrapped = false): string {
  const lines: string[] = [];
  for (const r of rows) {
    if (mergeWrapped && lines.length > 0 && r.isWrapped) lines[lines.length - 1] += r.text;
    else lines.push(r.text);
  }
  return lines
    .map((l) => l.replace(/\u00a0/g, ' '))
    .filter((l) => l.trim() !== '')
    .join(eol);
}

const SIDEBAR_WIDTH = 42;
const PANE_PADDING = 2;
const EXPECTED_SIDEBAR_START_OFFSET = SIDEBAR_WIDTH - PANE_PADDING;
const MAX_GUTTER_OFFSET_DRIFT = 16;

export function findPaneGutter(cols: number, rows: boolean[][]): PaneGutter | null {
  if (cols < 80 || rows.length < 3) return null;
  const colHasContent = new Array<boolean>(cols).fill(false);
  for (const row of rows) {
    for (let c = 0; c < cols; c++) {
      if (row[c]) colHasContent[c] = true;
    }
  }
  const hasRightContent = (row: boolean[], from: number): boolean => {
    for (let c = from; c < cols; c++) if (row[c]) return true;
    return false;
  };
  const hasLeftContent = (row: boolean[], to: number): boolean => {
    for (let c = 0; c < to; c++) if (row[c]) return true;
    return false;
  };
  const expectedSidebarStart = cols - EXPECTED_SIDEBAR_START_OFFSET;
  let best: PaneGutter | null = null;
  let bestDistance = Infinity;
  let c = Math.floor(cols * 0.35);
  while (c < cols) {
    if (colHasContent[c]) { c++; continue; }
    let e = c;
    while (e + 1 < cols && !colHasContent[e + 1]) e++;
    const rightStart = e + 1;
    const width = rightStart - c;
    const distance = Math.abs(rightStart - expectedSidebarStart);
    if (rightStart < cols && width >= 2 && distance <= MAX_GUTTER_OFFSET_DRIFT && distance < bestDistance) {
      let leftRows = 0;
      let rightRows = 0;
      for (const row of rows) {
        if (hasLeftContent(row, c)) leftRows++;
        if (hasRightContent(row, rightStart)) rightRows++;
      }
      if (leftRows >= 3 && rightRows >= 3) {
        best = { mainEnd: c, sidebarStart: rightStart };
        bestDistance = distance;
      }
    }
    c = rightStart;
  }
  return best;
}

function normalizeRange(range: SelectionRange): { start: SelectionPoint; end: SelectionPoint } {
  let start = range.start;
  let end = range.end;
  if (end.y < start.y || (end.y === start.y && end.x < start.x)) {
    const tmp = start;
    start = end;
    end = tmp;
  }
  return { start, end };
}

export function rowSpansForCopy(range: SelectionRange, gutter: PaneGutter | null): CopyRowSpan[] {
  const { start, end } = normalizeRange(range);
  const inSidebar = !!gutter && start.x >= gutter.sidebarStart;
  const spans: CopyRowSpan[] = [];
  for (let row = start.y; row <= end.y; row++) {
    let from = row === start.y ? start.x : 0;
    let to: number | undefined = row === end.y ? end.x : undefined;
    if (gutter) {
      if (inSidebar) {
        from = Math.max(from, gutter.sidebarStart);
        if (to !== undefined && to < from) to = from;
      } else {
        to = to === undefined ? gutter.mainEnd : Math.min(to, gutter.mainEnd);
        if (from > to) from = to;
      }
    }
    spans.push({ row, from, to });
  }
  return spans;
}

// 与 rowSpansForCopy 同一套左右分栏判定，但把每行的结束列显式算出来，供自绘选区高亮使用。
export function selectionRowSpans(range: SelectionRange, gutter: PaneGutter | null, cols: number): DisplayRowSpan[] {
  const { start, end } = normalizeRange(range);
  const inSidebar = !!gutter && start.x >= gutter.sidebarStart;
  const spans: DisplayRowSpan[] = [];
  for (let row = start.y; row <= end.y; row++) {
    let from = row === start.y ? start.x : 0;
    let to = row === end.y ? end.x : cols;
    if (gutter) {
      if (inSidebar) {
        from = Math.max(from, gutter.sidebarStart);
        to = Math.min(to, cols);
        if (to < from) to = from;
      } else {
        to = Math.min(to, gutter.mainEnd);
        if (from > to) from = to;
      }
    } else if (to < from) {
      to = from;
    }
    spans.push({ row, from, to });
  }
  return spans;
}
