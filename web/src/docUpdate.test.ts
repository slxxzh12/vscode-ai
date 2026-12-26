import { describe, it, expect } from 'vitest';
import { DOC_SLOTS, createDocState, normalizeDocState, selectedDocDirs } from './docUpdate';

describe('docUpdate', () => {
  it('默认状态：base 预填根目录，code 留空等待回填，其它为空且不勾选', () => {
    const s = createDocState('D:\\root');
    expect(DOC_SLOTS).toEqual(['code', 'knowledge', 'solution', 'verify', 'workflow', 'experience', 'skills', 'rules']);
    expect(s.base).toEqual({ path: 'D:\\root', selected: true });
    expect(s.code).toEqual({ path: '', selected: true });
    expect(s.knowledge).toEqual({ path: '', selected: false });
    expect(s.experience).toEqual({ path: '', selected: false });
    expect(s.skills).toEqual({ path: '', selected: false });
    expect(s.rules).toEqual({ path: '', selected: false });
  });

  it('normalizeDocState：保留已存路径与勾选，非法值回退', () => {
    const s = normalizeDocState({
      base: { path: 'D:\\root', selected: true },
      code: { path: 'D:\\c', selected: false },
      knowledge: { path: 'D:\\k', selected: true },
      solution: null,
      workflow: { path: 123, selected: 'yes' },
    }, 'D:\\fallback');
    expect(s.base).toEqual({ path: 'D:\\root', selected: true });
    expect(s.code).toEqual({ path: 'D:\\c', selected: false });
    expect(s.knowledge).toEqual({ path: 'D:\\k', selected: true });
    expect(s.solution).toEqual({ path: '', selected: false });
    expect(s.workflow).toEqual({ path: '', selected: false });
    expect(normalizeDocState(null, 'D:\\fallback').base.path).toBe('D:\\fallback');
  });

  it('normalizeDocState：旧数据无 base 时以旧 code 回填', () => {
    const s = normalizeDocState({ code: { path: 'D:\\legacy', selected: true } }, 'D:\\fallback');
    expect(s.base.path).toBe('D:\\legacy');
    expect(s.code.path).toBe('D:\\legacy');
  });

  it('selectedDocDirs：只取勾选且有路径的实际目录，去重，不含 base', () => {
    const s = createDocState('D:\\root');
    s.code = { path: 'D:\\code', selected: true };
    s.knowledge = { path: 'D:\\k', selected: true };
    s.solution = { path: 'D:\\k', selected: true };
    s.workflow = { path: 'D:\\w', selected: false };
    const list = selectedDocDirs(s);
    expect(list).toEqual(['D:\\code', 'D:\\k']);
    expect(list).not.toContain('D:\\root');
  });
});
