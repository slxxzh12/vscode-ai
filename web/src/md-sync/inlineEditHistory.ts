export interface InlineEditOp {
  from: number;
  to: number;
  before: string;
  after: string;
}

export interface HistoryApplyResult {
  text: string;
  op: InlineEditOp;
}

// 预览态内联编辑的撤销/重做栈：只记录线性操作，LIFO 撤销/重做。
export function createInlineEditHistory(limit = 100) {
  const undoStack: InlineEditOp[] = [];
  const redoStack: InlineEditOp[] = [];

  function push(op: InlineEditOp): void {
    if (op.before === op.after) return;
    undoStack.push({ ...op });
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
  }

  function undo(text: string): HistoryApplyResult | null {
    const op = undoStack.pop();
    if (!op) return null;
    if (text.slice(op.from, op.from + op.after.length) !== op.after) {
      undoStack.length = 0;
      redoStack.length = 0;
      return null;
    }
    const next = text.slice(0, op.from) + op.before + text.slice(op.from + op.after.length);
    redoStack.push(op);
    return { text: next, op };
  }

  function redo(text: string): HistoryApplyResult | null {
    const op = redoStack.pop();
    if (!op) return null;
    if (text.slice(op.from, op.from + op.before.length) !== op.before) {
      undoStack.length = 0;
      redoStack.length = 0;
      return null;
    }
    const next = text.slice(0, op.from) + op.after + text.slice(op.from + op.before.length);
    undoStack.push(op);
    return { text: next, op };
  }

  function clear(): void {
    undoStack.length = 0;
    redoStack.length = 0;
  }

  return {
    push,
    undo,
    redo,
    clear,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
  };
}
