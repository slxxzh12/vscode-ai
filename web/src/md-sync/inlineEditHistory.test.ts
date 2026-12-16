import { describe, it, expect } from 'vitest';
import { createInlineEditHistory } from './inlineEditHistory';

describe('inlineEditHistory', () => {
  it('撤销/重做最近一次编辑', () => {
    const h = createInlineEditHistory();
    h.push({ from: 6, to: 11, before: 'world', after: 'devflow' });
    const undone = h.undo('hello devflow');
    expect(undone?.text).toBe('hello world');
    expect(h.canRedo()).toBe(true);
    const redone = h.redo(undone!.text);
    expect(redone?.text).toBe('hello devflow');
  });

  it('连续撤销与重做遵循 LIFO', () => {
    const h = createInlineEditHistory();
    let doc = 'abc';
    const apply = (from: number, to: number, after: string) => {
      const before = doc.slice(from, to);
      h.push({ from, to, before, after });
      doc = doc.slice(0, from) + after + doc.slice(to);
    };
    apply(0, 1, 'A');
    apply(1, 2, 'B');
    expect(doc).toBe('ABc');
    doc = h.undo(doc)!.text;
    expect(doc).toBe('Abc');
    doc = h.undo(doc)!.text;
    expect(doc).toBe('abc');
    expect(h.undo(doc)).toBeNull();
    doc = h.redo(doc)!.text;
    expect(doc).toBe('Abc');
    doc = h.redo(doc)!.text;
    expect(doc).toBe('ABc');
    expect(h.redo(doc)).toBeNull();
  });

  it('新编辑清空重做栈；内容不一致时拒绝撤销', () => {
    const h = createInlineEditHistory();
    h.push({ from: 0, to: 1, before: 'a', after: 'b' });
    expect(h.undo('b')?.text).toBe('a');
    h.push({ from: 0, to: 1, before: 'x', after: 'y' });
    expect(h.canRedo()).toBe(false);
    expect(h.undo('zzz')).toBeNull();
    expect(h.canUndo()).toBe(false);
  });
});
