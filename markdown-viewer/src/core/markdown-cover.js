// Markdown PPT 封面页：把 frontmatter 元数据渲染成封面 HTML（纯字符串，不依赖 DOM）。
// 背景用 data-bg 交给 CSS：内置预设名走科技风背景，其它非空值按图片覆盖。
// 几何装饰用内联 SVG 真实 DOM（不用 CSS 伪元素），保证导出 PPT 截图也能看到。

const BG_PRESETS = new Set([
  'tech-blue',
  'tech-blue-grid',
  'tech-blue-orbit',
  'tech-dark',
  'tech-purple',
  'tech-cyan',
]);
const RESERVED_KEYS = new Set(['title', 'subtitle', 'author', 'date', 'company', 'logo', 'background']);

let geoSeq = 0;

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function svgOpen() {
  return '<svg class="df-ppt-cover-geo-svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">';
}

// 六边形网格 + 发光节点 + 三角切面
function geoHex(color) {
  const id = `dfhex${++geoSeq}`;
  return svgOpen()
    + `<defs><pattern id="${id}" width="58" height="50" patternUnits="userSpaceOnUse">`
    + `<path d="M14.5 0 L43.5 0 L58 25 L43.5 50 L14.5 50 L0 25 Z" fill="none" stroke="${color}" stroke-width="1"/>`
    + '</pattern></defs>'
    + `<rect width="1600" height="900" fill="url(#${id})" opacity="0.5"/>`
    + `<g fill="none" stroke="${color}">`
    + `<circle cx="320" cy="240" r="6" fill="${color}" stroke="none"/><circle cx="320" cy="240" r="26" opacity="0.45"/>`
    + `<circle cx="1280" cy="650" r="6" fill="${color}" stroke="none"/><circle cx="1280" cy="650" r="30" opacity="0.35"/>`
    + '<polygon points="1170,170 1260,170 1215,255" opacity="0.5"/>'
    + '<polygon points="250,690 350,690 300,780" opacity="0.4"/>'
    + '</g></svg>';
}

// 蓝图等距网格 + 三角折线 + 扫描光带
function geoGrid(color) {
  const id = `dfgrid${++geoSeq}`;
  const scan = `dfscan${geoSeq}`;
  return svgOpen()
    + `<defs><pattern id="${id}" width="80" height="80" patternUnits="userSpaceOnUse">`
    + `<path d="M80 0 H0 V80" fill="none" stroke="${color}" stroke-width="1" opacity="0.55"/>`
    + '</pattern>'
    + `<linearGradient id="${scan}" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0" stop-color="${color}" stop-opacity="0"/>`
    + `<stop offset="0.5" stop-color="${color}" stop-opacity="0.18"/>`
    + `<stop offset="1" stop-color="${color}" stop-opacity="0"/>`
    + '</linearGradient></defs>'
    + `<rect width="1600" height="900" fill="url(#${id})" opacity="0.32"/>`
    + `<rect x="-420" y="-200" width="680" height="1400" fill="url(#${scan})" transform="rotate(18 0 450)"/>`
    + `<g fill="none" stroke="${color}" opacity="0.6">`
    + '<polyline points="120,780 260,640 400,780 540,640"/>'
    + '<polyline points="1050,230 1190,90 1330,230 1470,90"/>'
    + '</g></svg>';
}

// 同心圆 / 雷达环 + 环绕光弧
function geoOrbit(color) {
  return svgOpen()
    + `<g fill="none" stroke="${color}">`
    + '<g transform="translate(1180 460)">'
    + '<circle r="110" opacity="0.6"/><circle r="190" opacity="0.4"/><circle r="280" opacity="0.25"/><circle r="380" opacity="0.14"/>'
    + '<circle r="110" stroke-dasharray="6 10" opacity="0.6"/>'
    + '<path d="M-110 0 A110 110 0 0 1 20 -108" stroke-width="3" opacity="0.9"/>'
    + `<circle cx="0" cy="0" r="6" fill="${color}" stroke="none"/>`
    + '</g>'
    + '<g transform="translate(300 300)" opacity="0.5">'
    + '<circle r="60"/><circle r="120"/>'
    + '<path d="M-120 0 A120 120 0 0 0 0 120" stroke-width="2"/>'
    + '</g>'
    + '</g>'
    + `<g fill="${color}" opacity="0.7">`
    + '<circle cx="1180" cy="350" r="4"/><circle cx="1070" cy="460" r="3"/><circle cx="1290" cy="540" r="3"/>'
    + '</g></svg>';
}

function geoFor(bg) {
  switch (bg) {
    case 'tech-blue': return geoHex('#4aa8ff');
    case 'tech-blue-grid': return geoGrid('#3f8bff');
    case 'tech-blue-orbit': return geoOrbit('#5ab6ff');
    case 'tech-dark': return geoGrid('#4f7fbf');
    case 'tech-purple': return geoOrbit('#b98cff');
    case 'tech-cyan': return geoHex('#3fd0d8');
    default: return ''; // 图片背景不再叠加几何
  }
}

/**
 * 生成封面页 HTML。
 * @param {Record<string, string>} meta frontmatter 元数据
 * @returns {string}
 */
export function buildCoverHtml(meta) {
  const m = meta || {};
  const background = typeof m.background === 'string' ? m.background.trim() : '';
  let bg = 'tech-blue';
  let bgImage = '';
  if (background) {
    if (BG_PRESETS.has(background)) bg = background;
    else { bg = 'image'; bgImage = background; }
  }

  const out = [];
  out.push(`<div class="df-ppt-cover" data-bg="${bg}">`);
  if (bgImage) out.push(`<img class="df-ppt-cover-bg" src="${escapeHtml(bgImage)}" alt="">`);
  const geo = geoFor(bg);
  if (geo) out.push(`<div class="df-ppt-cover-geo" aria-hidden="true">${geo}</div>`);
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
