import { escapeHtml, isMarkdownFile } from '@devflow/shared/markdown';
import { getLocale, t } from './i18n.js';

export { isMarkdownFile };

// 独立页面的主题变量来自 web/src/styles.css；浅色跟随系统偏好或显式 localStorage 主题
export const PAGE_THEME_CSS = `
:root {
  color-scheme: dark;
  --bg0: #1e2227; --bg1: #181d24; --bg2: #141920; --bg3: #0e1116; --bg4: #222932; --bg5: #262c34;
  --bd: #2a323e; --tx: #d5dae1; --tx1: #e6e9ef; --tx2: #9aa4b2;
  --ac: #2f6feb; --ac2: #4c9aff; --errtx: #fca5a5;
  --hlk: #ff7b72; --hls: #a5d6ff; --hlc: #8b949e; --hln: #79c0ff;
  --hlt: #d2a8ff; --hla: #79c0ff; --hlb: #ffa657;
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    color-scheme: light;
    --bg0: #eef1f5; --bg1: #f4f6f9; --bg2: #eef1f5; --bg3: #fafbfc; --bg4: #f0f2f5; --bg5: #e3e7ec;
    --bd: #d7dce3; --tx: #1f2937; --tx1: #111827; --tx2: #4b5563;
    --ac: #2563eb; --ac2: #2563eb; --errtx: #b91c1c;
    --hlk: #cf222e; --hls: #0a3069; --hlc: #6e7781; --hln: #0550ae;
    --hlt: #8250df; --hla: #953800; --hlb: #0550ae;
  }
}
/* 与 Web 端主题开关保持一致：同源静态页优先读 localStorage 的 devflow-theme */
:root[data-theme="light"] {
  color-scheme: light;
  --bg0: #eef1f5; --bg1: #f4f6f9; --bg2: #eef1f5; --bg3: #fafbfc; --bg4: #f0f2f5; --bg5: #e3e7ec;
  --bd: #d7dce3; --tx: #1f2937; --tx1: #111827; --tx2: #4b5563;
  --ac: #2563eb; --ac2: #2563eb; --errtx: #b91c1c;
  --hlk: #cf222e; --hls: #0a3069; --hlc: #6e7781; --hln: #0550ae;
  --hlt: #8250df; --hla: #953800; --hlb: #0550ae;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg0); color: var(--tx); }
.md-page { max-width: 920px; min-height: 320px; margin: 0 auto; padding: 28px 24px 64px; }
`;

// 同源时沿用 Web 端主题开关（localStorage.devflow-theme）；否则交给 prefers-color-scheme。
// 放在 <head> 里先于样式执行，避免先闪一下系统主题再切换；同时同步 Element Plus 暗色 class。
export const THEME_INIT_SCRIPT = `(function(){try{var d=document.documentElement;var ua=navigator.userAgent||'';var m=ua.match(/\\bEdg\\/(\\d+)/i);var legacy=/\\bEdge\\/\\d+/i.test(ua)||!!(m&&Number(m[1])<111);if(!legacy&&window.CSS&&typeof CSS.supports==='function'){try{legacy=!CSS.supports('color','color-mix(in srgb, red, blue)');}catch(e){}}if(legacy)d.classList.add('legacy-edge');var t=localStorage.getItem('devflow-theme');if(t==='light'||t==='dark'){d.dataset.theme=t;d.classList.toggle('dark',t==='dark');}else if(legacy){d.dataset.theme='light';d.classList.remove('dark');}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){d.classList.add('dark');}}catch(e){}})();`;

// 页面壳只嵌入 Markdown 原文，正文由 /_mdv standalone 共享渲染管线在浏览器端渲染与增强。
function scriptsHtml(text, filename, demoPptDir = '') {
  const config = JSON.stringify({
    theme: 'auto',
    locale: getLocale(),
    filename,
    content: text,
    ...(demoPptDir ? { demoPptDir } : {}),
  })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return [
    '<link rel="stylesheet" href="/_mdv/style.css">',
    `<script type="application/json" id="mdv-config">${config}</script>`,
    '<script type="module" src="/_mdv/index.js"></script>',
  ].join('');
}

export function renderMarkdownDocument(text, title, extraHtml = '', opts = {}) {
  const raw = String(text == null ? '' : text);
  const scripts = scriptsHtml(raw, title, opts.demoPptDir ? String(opts.demoPptDir) : '');
  const noscript = escapeHtml(t('markdown.need_js'));
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><script>${THEME_INIT_SCRIPT}</script><style>${PAGE_THEME_CSS}</style></head><body><article class="md-body md-page" data-mdv><noscript>${noscript}</noscript></article>${scripts}${extraHtml}</body></html>`;
}
