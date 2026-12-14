// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { EditorView, basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { historyField, undo } from '@codemirror/commands';
import { saveEditorHistory, readEditorHistory, clearEditorHistory, clearAllEditorHistories } from './editorHistory';

describe('editorHistory 序列化与 CodeMirror 撤销历史恢复', () => {
  beforeEach(() => clearAllEditorHistories());

  it('保存/读取/清除历史快照', () => {
    saveEditorHistory('p:a.md', { doc: 'hello', selection: { ranges: [] }, history: { done: [] } });
    expect(readEditorHistory('p:a.md')).toMatchObject({ doc: 'hello' });
    clearEditorHistory('p:a.md');
    expect(readEditorHistory('p:a.md')).toBeNull();
  });

  it('重新打开编辑器后仍可 Ctrl+Z 撤销上次编辑', () => {
    const host1 = document.createElement('div');
    document.body.appendChild(host1);
    const view1 = new EditorView({
      state: EditorState.create({ doc: 'hello', extensions: [basicSetup] }),
      parent: host1,
    });
    view1.dispatch({ changes: { from: 5, insert: ' world' } });
    expect(view1.state.doc.toString()).toBe('hello world');
    saveEditorHistory('p:a.md', view1.state.toJSON({ history: historyField }) as never);
    const saved = readEditorHistory('p:a.md')!;
    view1.destroy();
    host1.remove();

    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const state2 = EditorState.fromJSON(
      { doc: saved.doc, selection: saved.selection, history: saved.history },
      { extensions: [basicSetup] },
      { history: historyField },
    );
    const view2 = new EditorView({ state: state2, parent: host2 });
    undo(view2);
    expect(view2.state.doc.toString()).toBe('hello');
    view2.destroy();
    host2.remove();
  });
});
