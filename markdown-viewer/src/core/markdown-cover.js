// Markdown PPT 封面页：把 frontmatter / 首章节元数据渲染成封面 HTML（纯字符串，不依赖 DOM）。
// 背景用 data-bg 交给 CSS：6 套科幻预设（3 蓝 + 3 红）走深空场景（内联 SVG 由 scenes 模块确定性生成），
// 旧 tech-* 预设统一映射到 sci-fi-hud，其它非空值按自定义图片背景处理（不叠加场景）。
// 未显式写 background 时按文件名关键词推断预设，未命中默认 astro-mars（对应 cool-cover-astronomy-mars.md）；
// 标题按视觉宽度输出 data-title-size（xl/lg/md），字号与排版交给 CSS。

import { buildCoverScene } from './markdown-cover-scenes.js';

export const COVER_PRESETS = [
  'sci-fi-hud',
  'sci-fi-orbit',
  'sci-fi-circuit',
  'sci-fi-red-hud',
  'sci-fi-red-orbit',
  'sci-fi-red-circuit',
  'astro-mars',
  'astro-saturn',
  'astro-moon',
  'astro-comet',
];
const DEFAULT_BG = 'astro-mars';
const LEGACY_BG = 'sci-fi-hud';

// 文件名关键词推断：顺序即优先级（red-* 优先于对应蓝色关键词，天文关键词可带 astro- 前缀）。
const FILENAME_KEYWORDS = [
  ['red-hud', 'sci-fi-red-hud'],
  ['red-orbit', 'sci-fi-red-orbit'],
  ['red-circuit', 'sci-fi-red-circuit'],
  ['hud', 'sci-fi-hud'],
  ['orbit', 'sci-fi-orbit'],
  ['circuit', 'sci-fi-circuit'],
  ['astro-mars', 'astro-mars'],
  ['astro-saturn', 'astro-saturn'],
  ['astro-moon', 'astro-moon'],
  ['astro-comet', 'astro-comet'],
  ['mars', 'astro-mars'],
  ['saturn', 'astro-saturn'],
  ['moon', 'astro-moon'],
  ['comet', 'astro-comet'],
];

// 旧预设名（F0009 旧版）：统一映射到默认新风格，避免旧文档裂图或样式残留。
const LEGACY_PRESETS = new Set([
  'tech-blue',
  'tech-blue-grid',
  'tech-blue-orbit',
  'tech-dark',
  'tech-purple',
  'tech-cyan',
]);

const RESERVED_KEYS = new Set(['title', 'subtitle', 'author', 'date', 'company', 'department', 'team', 'logo', 'background', 'intro', 'description', 'profile', 'bio']);

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 按文件名推断封面预设：仅取 basename（按 /、\ 分割），去掉最后一个扩展名，转小写后按固定优先级匹配关键词。
 * @param {unknown} filename
 * @returns {'sci-fi-red-hud' | 'sci-fi-red-orbit' | 'sci-fi-red-circuit' | 'sci-fi-hud' | 'sci-fi-orbit' | 'sci-fi-circuit' | ''}
 */
export function inferCoverBackground(filename) {
  if (typeof filename !== 'string') return '';
  const base = filename.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
  for (const [keyword, preset] of FILENAME_KEYWORDS) {
    if (stem.includes(keyword)) return preset;
  }
  return '';
}

/**
 * 解析 background：显式值优先（预设含旧名映射 → 其它非空值为 image）；
 * 显式值为空时按 options.filename 推断预设；仍未命中则回落默认 astro-mars（cool-cover-astronomy-mars.md）。
 * @param {unknown} raw
 * @param {{ filename?: string }} [options]
 * @returns {{ bg: 'sci-fi-hud' | 'sci-fi-orbit' | 'sci-fi-circuit' | 'sci-fi-red-hud' | 'sci-fi-red-orbit' | 'sci-fi-red-circuit' | 'astro-mars' | 'astro-saturn' | 'astro-moon' | 'astro-comet' | 'image', image: string }}
 */
export function resolveCoverBackground(raw, options) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    const inferred = inferCoverBackground(options && options.filename);
    return { bg: inferred || DEFAULT_BG, image: '' };
  }
  const lower = value.toLowerCase();
  if (COVER_PRESETS.includes(lower)) return { bg: lower, image: '' };
  if (LEGACY_PRESETS.has(lower)) return { bg: LEGACY_BG, image: '' };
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
 * @param {Record<string, string>} meta frontmatter / 首章节元数据
 * @param {{ filename?: string }} [options]
 * @returns {string}
 */
export function buildCoverHtml(meta, options) {
  const m = meta || {};
  const { bg, image } = resolveCoverBackground(m.background, options);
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
  const hint = options && typeof options.hint === 'string' ? options.hint.trim() : '';
  if (hint) out.push(`<div class="df-ppt-cover-hint">${escapeHtml(hint)}</div>`);
  out.push('</div>');

  const rawBits = [m.author, m.date, m.company, m.department, m.team]
    .filter((v) => typeof v === 'string' && v.trim());
  const metaBits = [...new Set(rawBits.map((v) => v.trim()))];
  const introRaw = [m.intro, m.description, m.profile, m.bio]
    .find((v) => typeof v === 'string' && v.trim());
  const intro = typeof introRaw === 'string' ? introRaw.trim() : '';
  const extras = Object.keys(m).filter((k) => !RESERVED_KEYS.has(k) && String(m[k] == null ? '' : m[k]).trim());
  if (metaBits.length || intro || extras.length) {
    out.push('<div class="df-ppt-cover-corner">');
    if (metaBits.length) {
      const items = metaBits.map((v) => `<span class="df-ppt-cover-meta-item">${escapeHtml(v)}</span>`).join('');
      out.push(`<div class="df-ppt-cover-meta">${items}</div>`);
    }
    if (intro) out.push(`<p class="df-ppt-cover-intro">${escapeHtml(intro)}</p>`);
    if (extras.length) {
      out.push('<ul class="df-ppt-cover-extra">');
      for (const key of extras) {
        out.push(`<li><span class="df-ppt-cover-extra-key">${escapeHtml(key)}</span><span class="df-ppt-cover-extra-val">${escapeHtml(m[key])}</span></li>`);
      }
      out.push('</ul>');
    }
    out.push('</div>');
  }
  out.push('</div>');
  return out.join('');
}
