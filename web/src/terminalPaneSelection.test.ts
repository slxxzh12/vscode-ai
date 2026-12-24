import { describe, it, expect } from 'vitest';
import { findPaneGutter, joinCopyRows, rowSpansForCopy, selectionRowSpans } from './terminalPaneSelection';

function buildScreen(cols: number, rows: number, fill: (row: number, col: number) => boolean): boolean[][] {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => fill(r, c)));
}

describe('findPaneGutter', () => {
  it('识别右侧 42 列侧栏前的空白分隔带', () => {
    const cols = 140;
    const rows = buildScreen(cols, 12, (r, c) => {
      if (c >= 100 && c < 136) return r < 6;
      if (c >= 2 && c <= 95) return r % 2 === 0;
      return false;
    });
    expect(findPaneGutter(cols, rows)).toEqual({ mainEnd: 96, sidebarStart: 100 });
  });

  it('主区域内容较短时仍按侧栏起点识别分隔带', () => {
    const cols = 140;
    const rows = buildScreen(cols, 12, (r, c) => {
      if (c >= 100 && c < 136) return r < 5;
      if (c >= 2 && c <= 40) return true;
      return false;
    });
    const gutter = findPaneGutter(cols, rows);
    expect(gutter?.sidebarStart).toBe(100);
    expect(gutter!.mainEnd).toBeLessThanOrEqual(96);
  });

  it('没有右侧内容时返回 null', () => {
    const cols = 140;
    const rows = buildScreen(cols, 12, (r, c) => c >= 2 && c <= 90 && r % 2 === 0);
    expect(findPaneGutter(cols, rows)).toBeNull();
  });
});

describe('rowSpansForCopy', () => {
  const gutter = { mainEnd: 96, sidebarStart: 100 };

  it('主区域跨行选区截断到分隔带，不包含右侧栏', () => {
    const spans = rowSpansForCopy({ start: { x: 2, y: 3 }, end: { x: 110, y: 5 } }, gutter);
    expect(spans).toEqual([
      { row: 3, from: 2, to: 96 },
      { row: 4, from: 0, to: 96 },
      { row: 5, from: 0, to: 96 },
    ]);
  });

  it('单行选区在主区域内则结束列不越过侧栏', () => {
    const spans = rowSpansForCopy({ start: { x: 4, y: 3 }, end: { x: 120, y: 3 } }, gutter);
    expect(spans).toEqual([{ row: 3, from: 4, to: 96 }]);
  });

  it('从侧栏开始选择时只保留侧栏列', () => {
    const spans = rowSpansForCopy({ start: { x: 105, y: 2 }, end: { x: 120, y: 4 } }, gutter);
    expect(spans).toEqual([
      { row: 2, from: 105, to: undefined },
      { row: 3, from: 100, to: undefined },
      { row: 4, from: 100, to: 120 },
    ]);
  });

  it('反向选区自动归一化', () => {
    const spans = rowSpansForCopy({ start: { x: 20, y: 5 }, end: { x: 5, y: 3 } }, gutter);
    expect(spans).toEqual([
      { row: 3, from: 5, to: 96 },
      { row: 4, from: 0, to: 96 },
      { row: 5, from: 0, to: 20 },
    ]);
  });
});

describe('selectionRowSpans', () => {
  const gutter = { mainEnd: 96, sidebarStart: 100 };

  it('主区域多行选区每行都在分隔带截断，不横跨到右侧', () => {
    const spans = selectionRowSpans({ start: { x: 2, y: 3 }, end: { x: 110, y: 5 } }, gutter, 140);
    expect(spans).toEqual([
      { row: 3, from: 2, to: 96 },
      { row: 4, from: 0, to: 96 },
      { row: 5, from: 0, to: 96 },
    ]);
  });

  it('单行主区域选区结束列不越过侧栏', () => {
    const spans = selectionRowSpans({ start: { x: 4, y: 3 }, end: { x: 120, y: 3 } }, gutter, 140);
    expect(spans).toEqual([{ row: 3, from: 4, to: 96 }]);
  });

  it('从侧栏开始选择时每行只保留侧栏列', () => {
    const spans = selectionRowSpans({ start: { x: 105, y: 2 }, end: { x: 120, y: 4 } }, gutter, 140);
    expect(spans).toEqual([
      { row: 2, from: 105, to: 140 },
      { row: 3, from: 100, to: 140 },
      { row: 4, from: 100, to: 120 },
    ]);
  });

  it('无分隔带时按整行范围输出', () => {
    const spans = selectionRowSpans({ start: { x: 3, y: 1 }, end: { x: 10, y: 2 } }, null, 80);
    expect(spans).toEqual([
      { row: 1, from: 3, to: 80 },
      { row: 2, from: 0, to: 10 },
    ]);
  });
});

describe('joinCopyRows', () => {
  it('多行复制保留分行，不因 isWrapped 拼成一行', () => {
    const rows = [
      { text: 'line1', isWrapped: false },
      { text: 'line2', isWrapped: true },
      { text: 'line3', isWrapped: true },
    ];
    expect(joinCopyRows(rows, '\r\n')).toBe('line1\r\nline2\r\nline3');
  });

  it('末尾空行被去掉，nbsp 转为空格', () => {
    expect(joinCopyRows([{ text: 'a\u00a0b' }, { text: '' }, { text: '' }])).toBe('a b');
  });

  it('中间空行与纯空白行一律去掉', () => {
    const rows = [
      { text: 'line1' },
      { text: '' },
      { text: '   ' },
      { text: '\u00a0\u00a0' },
      { text: 'line2' },
    ];
    expect(joinCopyRows(rows, '\r\n')).toBe('line1\r\nline2');
  });
});
