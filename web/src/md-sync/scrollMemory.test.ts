import { describe, it, expect, beforeEach } from 'vitest';
import { readScrollState, saveScrollState, clearScrollState, clearAllScrollStates } from './scrollMemory';

describe('scrollMemory', () => {
  beforeEach(() => clearAllScrollStates());

  it('按 key 分别记住预览与源码滚动位置', () => {
    saveScrollState('project:p1:a.md', { previewTop: 120 });
    saveScrollState('project:p1:a.md', { editorTop: 48 });
    saveScrollState('project:p1:b.md', { previewTop: 300 });
    expect(readScrollState('project:p1:a.md')).toEqual({ previewTop: 120, editorTop: 48 });
    expect(readScrollState('project:p1:b.md')).toEqual({ previewTop: 300, editorTop: 0 });
  });

  it('非法/负值归零，clear 移除单个 key', () => {
    saveScrollState('k', { previewTop: -5, editorTop: Number.NaN });
    expect(readScrollState('k')).toEqual({ previewTop: 0, editorTop: 0 });
    saveScrollState('k', { previewTop: 10 });
    clearScrollState('k');
    expect(readScrollState('k')).toEqual({ previewTop: 0, editorTop: 0 });
  });
});
