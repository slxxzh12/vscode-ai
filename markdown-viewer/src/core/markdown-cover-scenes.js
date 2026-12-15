// Markdown PPT 封面科幻场景（内联 SVG）。
// 场景只由预设枚举、内部常量与确定性伪随机数生成，不拼接任何用户输入，
// 不使用 Math.random()，保证同一预设每次输出完全一致、可测试、可被导出截图。

const PALETTES = {
  'sci-fi-hud': { kind: 'hud', accent: '#5cc8ff', accent2: '#7c9cff' },
  'sci-fi-orbit': { kind: 'orbit', accent: '#7aa7ff', accent2: '#a78bfa' },
  'sci-fi-circuit': { kind: 'circuit', accent: '#4fe3d0', accent2: '#5cc8ff' },
};

function hashSeed(text) {
  let h = 2166136261 >>> 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

function svgOpen(kind) {
  return `<svg class="df-ppt-cover-scene-svg" data-scene="${kind}" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">`;
}

function stars(rng, count, color, opacityBase) {
  const out = ['<g class="df-cover-stars">'];
  for (let i = 0; i < count; i++) {
    const x = r2(rng() * 1600);
    const y = r2(rng() * 900);
    const r = r2(0.6 + rng() * 1.6);
    const opacity = r2((opacityBase || 0.25) + rng() * 0.6);
    const cls = `df-cover-star df-cover-star--${'abc'[i % 3]}`;
    out.push(`<circle class="${cls}" cx="${x}" cy="${y}" r="${r}" fill="${color}" opacity="${opacity}"/>`);
  }
  out.push('</g>');
  return out.join('');
}

function arcPath(r, startDeg, endDeg) {
  const s = (startDeg * Math.PI) / 180;
  const e = (endDeg * Math.PI) / 180;
  const x1 = r * Math.cos(s);
  const y1 = r * Math.sin(s);
  const x2 = r * Math.cos(e);
  const y2 = r * Math.sin(e);
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg >= startDeg ? 1 : 0;
  return `M${r2(x1)} ${r2(y1)} A${r} ${r} 0 ${large} ${sweep} ${r2(x2)} ${r2(y2)}`;
}

function cornerBrackets(color, inset, len) {
  const a = inset;
  const b = inset + len;
  return `<g fill="none" stroke="${color}" stroke-width="2" opacity="0.5">`
    + `<path d="M${a} ${b} V${a} H${b}"/>`
    + `<path d="M${1600 - b} ${a} H${1600 - a} V${b}"/>`
    + `<path d="M${1600 - a} ${900 - b} V${900 - a} H${1600 - b}"/>`
    + `<path d="M${b} ${900 - a} H${a} V${900 - b}"/>`
    + '</g>';
}

function hudScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('hud')];
  out.push(
    `<defs><radialGradient id="df-cover-hud-glow" cx="50%" cy="50%" r="50%">`
    + `<stop offset="0" stop-color="${a}" stop-opacity="0.28"/>`
    + `<stop offset="0.55" stop-color="${a2}" stop-opacity="0.1"/>`
    + `<stop offset="1" stop-color="${a2}" stop-opacity="0"/>`
    + '</radialGradient></defs>',
  );
  out.push(stars(rng, 84, a, 0.25));
  out.push('<circle cx="1180" cy="450" r="380" fill="url(#df-cover-hud-glow)" opacity="0.7"/>');
  out.push('<g stroke="' + a + '" opacity="0.18" fill="none">'
    + '<line x1="720" y1="450" x2="1580" y2="450" stroke-dasharray="4 14"/>'
    + '<line x1="1180" y1="60" x2="1180" y2="840" stroke-dasharray="4 14"/>'
    + '</g>');
  out.push('<g transform="translate(1180 450)" fill="none" stroke="' + a + '">'
    + '<circle r="128" stroke-width="1.5" opacity="0.6"/>'
    + '<circle r="128" stroke-width="1" stroke-dasharray="6 10" opacity="0.45"/>'
    + '<circle r="210" stroke-width="1.2" opacity="0.38"/>'
    + '<circle r="300" stroke-width="1" stroke-dasharray="2 12" opacity="0.25"/>'
    + '<circle r="392" stroke-width="1" opacity="0.14"/>'
    + `<path d="${arcPath(210, -70, -12)}" stroke="${a2}" stroke-width="3" opacity="0.85"/>`
    + `<path d="${arcPath(300, 28, 92)}" stroke="${a}" stroke-width="2" opacity="0.55"/>`
    + `<circle r="6" fill="${a}" stroke="none"/>`
    + '</g>');
  // HUD 角度刻度（每 5° 一根，每 30° 加长）
  const ticks = ['<g fill="none" stroke="' + a + '" opacity="0.42">'];
  for (let i = 0; i < 72; i++) {
    const deg = i * 5;
    const rad = (deg * Math.PI) / 180;
    const major = i % 6 === 0;
    const inner = major ? 314 : 324;
    const outer = major ? 344 : 334;
    const x1 = 1180 + inner * Math.cos(rad);
    const y1 = 450 + inner * Math.sin(rad);
    const x2 = 1180 + outer * Math.cos(rad);
    const y2 = 450 + outer * Math.sin(rad);
    ticks.push(`<line x1="${r2(x1)}" y1="${r2(y1)}" x2="${r2(x2)}" y2="${r2(y2)}" stroke-width="${major ? 2 : 1}"/>`);
  }
  ticks.push('</g>');
  out.push(ticks.join(''));
  // 右侧面板细线
  out.push(`<g fill="none" stroke="${a}" opacity="0.22">`
    + '<path d="M1340 620 H1530 V760 H1400"/>'
    + '<path d="M760 220 H910 V110"/>'
    + '</g>');
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

function orbitScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('orbit')];
  out.push(
    `<defs><radialGradient id="df-cover-orbit-planet" cx="32%" cy="26%" r="78%">`
    + `<stop offset="0" stop-color="${a2}" stop-opacity="0.55"/>`
    + `<stop offset="0.45" stop-color="${a}" stop-opacity="0.22"/>`
    + '<stop offset="1" stop-color="#030512" stop-opacity="0.98"/>'
    + '</radialGradient></defs>',
  );
  out.push(stars(rng, 96, a, 0.22));
  // 右下大行星弧线
  out.push(`<circle cx="1390" cy="880" r="430" fill="url(#df-cover-orbit-planet)"/>`);
  out.push(`<circle cx="1390" cy="880" r="430" fill="none" stroke="${a}" stroke-width="1.5" opacity="0.35"/>`);
  out.push(`<path d="${arcPath(430, -128, -52)}" fill="none" stroke="${a}" stroke-width="4" opacity="0.7" transform="translate(1390 880)"/>`);
  // 多层椭圆轨道
  out.push(`<g fill="none" stroke="${a}" transform="rotate(-22 1390 860)">`
    + '<ellipse cx="1390" cy="860" rx="820" ry="232" opacity="0.16"/>'
    + '<ellipse cx="1390" cy="860" rx="700" ry="190" opacity="0.34"/>'
    + '<ellipse cx="1390" cy="860" rx="560" ry="150" opacity="0.26" stroke-dasharray="10 16"/>'
    + '</g>');
  out.push(`<g transform="rotate(-22 1390 860)" fill="${a}">`
    + '<circle cx="690" cy="860" r="5" opacity="0.85"/>'
    + '<circle cx="1950" cy="830" r="4" opacity="0.6"/>'
    + '<circle cx="1390" cy="710" r="3.5" opacity="0.65"/>'
    + `<circle cx="960" cy="1010" r="4" fill="${a2}" opacity="0.8"/>`
    + '</g>');
  // 星图坐标刻度（顶部 + 右侧）
  const topTicks = ['<g stroke="' + a + '" opacity="0.38">'];
  for (let i = 0; i < 18; i++) {
    const x = 880 + i * 40;
    const len = i % 4 === 0 ? 20 : 10;
    topTicks.push(`<line x1="${x}" y1="30" x2="${x}" y2="${30 + len}" stroke-width="${i % 4 === 0 ? 2 : 1}"/>`);
  }
  topTicks.push('</g>');
  out.push(topTicks.join(''));
  const sideTicks = ['<g stroke="' + a + '" opacity="0.34">'];
  for (let i = 0; i < 14; i++) {
    const y = 90 + i * 40;
    const len = i % 4 === 0 ? 20 : 10;
    sideTicks.push(`<line x1="1572" y1="${y}" x2="${1572 - len}" y2="${y}" stroke-width="${i % 4 === 0 ? 2 : 1}"/>`);
  }
  sideTicks.push('</g>');
  out.push(sideTicks.join(''));
  out.push(`<g fill="none" stroke="${a}" opacity="0.22">`
    + '<path d="M980 120 H1100 V84"/>'
    + '<path d="M820 700 H900 V780"/>'
    + '</g>');
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

function circuitScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('circuit')];
  out.push(stars(rng, 34, a2, 0.15));
  // 面板分隔细线
  out.push(`<g fill="none" stroke="${a}" opacity="0.2">`
    + '<rect x="1120" y="76" width="420" height="232" rx="12"/>'
    + '<line x1="1120" y1="140" x2="1540" y2="140"/>'
    + '<path d="M620 760 H940 V860"/>'
    + '<path d="M1280 430 V620 H1460"/>'
    + '</g>');
  // 电路走线：正交 + 45° 折线，节点对齐到 20 网格
  const traces = [];
  const nodes = [];
  for (let i = 0; i < 18; i++) {
    let x = 640 + Math.round(rng() * 46) * 20;
    let y = Math.round(rng() * 44) * 20;
    const pts = [[x, y]];
    const segs = 3 + Math.floor(rng() * 3);
    for (let s = 0; s < segs; s++) {
      const mode = Math.floor(rng() * 3);
      const len = (2 + Math.floor(rng() * 8)) * 20;
      const sx = rng() < 0.5 ? -1 : 1;
      const sy = rng() < 0.5 ? -1 : 1;
      let nx = x;
      let ny = y;
      if (mode === 0) nx = x + sx * len;
      else if (mode === 1) ny = y + sy * len;
      else { nx = x + sx * len; ny = y + sy * len; }
      nx = Math.min(1580, Math.max(560, nx));
      ny = Math.min(880, Math.max(20, ny));
      if (nx === x && ny === y) continue;
      pts.push([nx, ny]);
      x = nx;
      y = ny;
    }
    const d = pts.map((p, idx) => `${idx ? 'L' : 'M'}${p[0]} ${p[1]}`).join(' ');
    traces.push(`<path d="${d}" fill="none" stroke="${a}" stroke-width="1.4" opacity="${r2(0.28 + rng() * 0.22)}"/>`);
    const start = pts[0];
    const end = pts[pts.length - 1];
    nodes.push(`<circle cx="${start[0]}" cy="${start[1]}" r="3.4" fill="${a}" opacity="0.72"/>`);
    nodes.push(`<circle cx="${end[0]}" cy="${end[1]}" r="4.2" fill="none" stroke="${a}" stroke-width="1.4" opacity="0.75"/>`);
    if (i % 3 === 0) {
      const mid = pts[Math.floor(pts.length / 2)];
      nodes.push(`<rect x="${mid[0] - 4}" y="${mid[1] - 4}" width="8" height="8" fill="none" stroke="${a2}" stroke-width="1.2" opacity="0.6"/>`);
    }
  }
  out.push('<g class="df-cover-circuit-trace">' + traces.join('') + '</g>');
  out.push('<g class="df-cover-circuit-node">' + nodes.join('') + '</g>');
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

/**
 * 生成封面场景内联 SVG。
 * @param {string} preset 预设名（sci-fi-hud / sci-fi-orbit / sci-fi-circuit）
 * @returns {string} SVG 字符串；未知预设或图片背景返回空字符串
 */
export function buildCoverScene(preset) {
  const key = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const palette = PALETTES[key];
  if (!palette) return '';
  const rng = makeRng(hashSeed(key));
  if (palette.kind === 'hud') return hudScene(rng, palette);
  if (palette.kind === 'orbit') return orbitScene(rng, palette);
  return circuitScene(rng, palette);
}
