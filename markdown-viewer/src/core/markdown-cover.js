// Markdown PPT 封面页：把 frontmatter 元数据渲染成封面 HTML（纯字符串，不依赖 DOM）。
// 背景用 data-bg 交给 CSS：3 套科幻预设走深空场景（内联 SVG 由 scenes 模块确定性生成），
// 旧 tech-* 预设统一映射到 sci-fi-hud，其它非空值按自定义图片背景处理（不叠加场景）。
// 标题按视觉宽度输出 data-title-size（xl/lg/md），字号与排版交给 CSS。

import { buildCoverScene } from './markdown-cover-scenes.js';

export const COVER_PRESETS = ['sci-fi-hud', 'sci-fi-orbit', 'sci-fi-circuit'];
const DEFAULT_BG = 'sci-fi-hud';

// 旧预设名（F0009 旧版）：统一映射到默认新风格，避免旧文档裂图或样式残留。
const LEGACY_PRESETS = new Set([
  'tech-blue',
  'tech-blue-grid',
  'tech-blue-orbit',
  'tech-dark',
  'tech-purple',
  'tech-cyan',
]);

const RESERVED_KEYS = new Set(['title', 'subtitle', 'author', 'date', 'company', 'logo', 'background']);

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 解析 background：预设（含旧名映射）→ 新预设名；其它非空值 → image（保留原始大小写与路径）。
 * @param {unknown} raw
 * @returns {{ bg: 'sci-fi-hud' | 'sci-fi-orbit' | 'sci-fi-circuit' | 'image', image: string }}
 */
export function resolveCoverBackground(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { bg: DEFAULT_BG, image: '' };
  const lower = value.toLowerCase();
  if (COVER_PRESETS.includes(lower)) return { bg: lower, image: '' };
  if (LEGACY_PRESETS.has(lower)) return { bg: DEFAULT_BG, image: '' };
  return { bg: 'image', image: value };
}

function isWideChar(code) {
  return code >= 0x1100 && (
    code <= 0x115f
    || code === 0x2329
    || code === 0x232a
    || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe10 && code <= 0xfe19)
    || (code >= 0xfe30 && code <= 0xfe6f)
    || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6)
    || (code >= 0x1f300 && code <= 0x1f64f)
    || (code >= 0x1f900 && code <= 0x1f9ff)
    || (code >= 0x20000 && code <= 0x3fffd)
  );
}

/**
 * 标题视觉宽度分档：CJK/全角/emoji 计 2，其余计 1；≤24 → xl，≤48 → lg，>48 → md。
 * @param {unknown} title
 * @returns {'xl' | 'lg' | 'md'}
 */
export function coverTitleSize(title) {
  const text = String(title == null ? '' : title);
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) || 0;
    width += isWideChar(code) ? 2 : 1;
  }
  if (width <= 24) return 'xl';
  if (width <= 48) return 'lg';
  return 'md';
}

/**
 * 生成封面页 HTML。
 * @param {Record<string, string>} meta frontmatter 元数据
 * @returns {string}
 */
export function buildCoverHtml(meta) {
  const m = meta || {};
  const { bg, image } = resolveCoverBackground(m.background);
  const titleSize = m.title ? coverTitleSize(m.title) : '';

  const out = [];
  out.push(`<div class="df-ppt-cover" data-bg="${bg}"${titleSize ? ` data-title-size="${titleSize}"` : ''}>`);
  if (image) out.push(`<img class="df-ppt-cover-bg" src="${escapeHtml(image)}" alt="">`);
  if (bg !== 'image') {
    const scene = buildCoverScene(bg);
    if (scene) out.push(`<div class="df-ppt-cover-geo" aria-hidden="true">${scene}</div>`);
  }
  if (m.logo) out.push(`<img class="df-ppt-cover-logo" src="${escapeHtml(m.logo)}" alt="">`);
  out.push('<div class="df-ppt-cover-inner">');
  if (m.title) out.push(`<h1 class="df-ppt-cover-title">${escapeHtml(m.title)}</h1>`);
  if (m.subtitle) out.push(`<p class="df-ppt-cover-subtitle">${escapeHtml(m.subtitle)}</p>`);
  const metaBits = [m.author, m.date, m.company]
    .filter((v) => typeof v === 'string' && v.trim())
    .map(escapeHtml);
  if (metaBits.length) {
    out.push(`<div class="df-ppt-cover-meta">${metaBits.join('<span class="df-ppt-cover-dot">·</span>')}</div>`);
  }
  out.push('</div>');

  const extras = Object.keys(m).filter((k) => !RESERVED_KEYS.has(k) && String(m[k] == null ? '' : m[k]).trim());
  if (extras.length) {
    out.push('<ul class="df-ppt-cover-extra">');
    for (const key of extras) {
      out.push(`<li><span class="df-ppt-cover-extra-key">${escapeHtml(key)}</span><span class="df-ppt-cover-extra-val">${escapeHtml(m[key])}</span></li>`);
    }
    out.push('</ul>');
  }
  out.push('</div>');
  return out.join('');
}
