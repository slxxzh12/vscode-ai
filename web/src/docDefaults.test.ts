import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defaultDocPaths, joinRoot, detectDocDefaults, normalizeDocRoot } from './docDefaults';

function ok(data: unknown) { return { ok: true, statusText: 'OK', json: async () => data } as any; }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ paths: { skills: '/repo/.opencode/skills' } })));
});

describe('docDefaults', () => {
  it('Windows 根目录套用文档仓默认结构', () => {
    expect(joinRoot('D:\\root\\devflow\\devflow', 'docs/knowledge')).toBe('D:\\root\\devflow\\devflow\\docs\\knowledge');
    const p = defaultDocPaths('D:\\root\\devflow\\devflow');
    expect(p.code).toBe('D:\\root\\devflow\\devflow\\code');
    expect(p.knowledge).toBe('D:\\root\\devflow\\devflow\\docs\\knowledge');
    expect(p.solution).toBe('D:\\root\\devflow\\devflow\\docs\\version');
    expect(p.workflow).toBe('D:\\root\\devflow\\devflow\\docs\\learn');
    expect(p.experience).toBe('D:\\root\\devflow\\devflow\\docs\\memory');
    expect(p.skills).toBe('D:\\root\\devflow\\devflow\\.opencode\\skills');
    expect(p.rules).toBe('D:\\root\\devflow\\devflow\\.opencode\\rules');
  });

  it('POSIX 根目录套用文档仓默认结构', () => {
    const p = defaultDocPaths('/work/devflow/');
    expect(p.code).toBe('/work/devflow/code');
    expect(p.knowledge).toBe('/work/devflow/docs/knowledge');
    expect(p.solution).toBe('/work/devflow/docs/version');
    expect(p.skills).toBe('/work/devflow/.opencode/skills');
    expect(p.rules).toBe('/work/devflow/.opencode/rules');
  });

  it('选中 docs/document 等文档目录时自动提升到上一级', () => {
    expect(normalizeDocRoot('D:\\repo\\docs')).toBe('D:\\repo');
    expect(normalizeDocRoot('D:\\repo\\document\\')).toBe('D:\\repo');
    expect(normalizeDocRoot('/repo/documents')).toBe('/repo');
    expect(normalizeDocRoot('D:\\repo\\docs\\version')).toBe('D:\\repo\\docs\\version');
    expect(normalizeDocRoot('D:\\repo')).toBe('D:\\repo');
    expect(normalizeDocRoot('/docs')).toBe('/');
    expect(normalizeDocRoot('D:\\docs')).toBe('D:\\');
  });

  it('调用后端识别仓库里的配置目录', async () => {
    const r = await detectDocDefaults('D:\\repo');
    expect(r.paths.skills).toBe('/repo/.opencode/skills');
    expect(fetch).toHaveBeenCalledWith('/api/pipeline/defaults?root=D%3A%5Crepo');
  });

  it('create 时带上创建参数', async () => {
    await detectDocDefaults('D:\\repo', { create: true });
    expect(fetch).toHaveBeenCalledWith('/api/pipeline/defaults?root=D%3A%5Crepo&create=1');
  });
});
