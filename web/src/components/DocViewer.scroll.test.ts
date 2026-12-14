// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import FilePreview from './FilePreview.vue';
import { clearAllScrollStates } from '../md-sync/scrollMemory';

afterEach(() => { vi.unstubAllGlobals(); clearAllScrollStates(); });
function okJson(body: unknown) { return { ok: true, json: async () => body }; }

describe('FilePreview 页签切换滚动位置记忆', () => {
  it('卸载后重新挂载 Markdown 预览恢复原滚动位置', async () => {
    const md = '# Title\n\n' + Array.from({ length: 30 }, (_, i) => `paragraph ${i}\n`).join('\n');
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      if (String(u).startsWith('/api/file?')) return okJson({ name: 'a.md', path: 'a.md', size: md.length, content: md });
      return okJson({});
    }));
    const w1 = mountC(FilePreview, { props: { projectId: 'p', path: 'a.md', name: 'a.md' } });
    await flushPromises();
    await new Promise((r) => setTimeout(r, 30));
    await flushPromises();
    const scroller = w1.find('.scroll').element as HTMLElement;
    scroller.scrollTop = 137;
    scroller.dispatchEvent(new Event('scroll'));
    w1.unmount();

    const w2 = mountC(FilePreview, { props: { projectId: 'p', path: 'a.md', name: 'a.md' } });
    await flushPromises();
    await new Promise((r) => setTimeout(r, 30));
    await flushPromises();
    expect((w2.find('.scroll').element as HTMLElement).scrollTop).toBe(137);
    w2.unmount();
  });
});
