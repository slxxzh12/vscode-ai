import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';
import { createApp, h } from 'vue';
import MarkdownViewer from './vue/MarkdownViewer.vue';
import { extractStyleBlocks } from './core/markdown-css.js';
import { splitMarkdownSlides } from './core/markdown-slides.js';

type StandaloneConfig = {
  content?: string;
  html?: string;
  filename?: string;
  theme?: 'dark' | 'light' | 'auto';
  locale?: 'zh-CN' | 'en';
  ppt?: boolean;
  demoPptDir?: string;
};

function readConfig(): StandaloneConfig {
  const node = document.getElementById('mdv-config');
  if (!node || !node.textContent) return {};
  try {
    return JSON.parse(node.textContent) as StandaloneConfig;
  } catch {
    return {};
  }
}

// PPT 与否由客户端按共享切页逻辑判定，与服务端页面壳解耦。
function isPptContent(content: string): boolean {
  const { markdown } = extractStyleBlocks(content || '');
  return splitMarkdownSlides(markdown).length > 1;
}

function mountOne(root: HTMLElement) {
  const cfg = readConfig();
  const content = cfg.content ?? '';
  const html = cfg.html;
  const ppt = cfg.ppt ?? isPptContent(content);
  const host = document.createElement('div');
  host.className = 'md-page';
  root.replaceWith(host);
  createApp({
    render: () =>
      h(MarkdownViewer, {
        content,
        ...(html ? { html } : {}),
        filename: cfg.filename,
        theme: cfg.theme || 'auto',
        locale: cfg.locale || 'zh-CN',
        ppt,
        ...(cfg.demoPptDir ? { demoPptDir: cfg.demoPptDir } : {}),
        pageStyleBlocks: true,
      }),
  }).mount(host);
}

function boot() {
  for (const root of Array.from(document.querySelectorAll<HTMLElement>('article.md-page[data-mdv]'))) {
    mountOne(root);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
