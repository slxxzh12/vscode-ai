// Markdown PPT 封面科幻场景（内联 SVG）。
// 场景只由预设枚举、内部常量与确定性伪随机数生成，不拼接任何用户输入，
// 不使用 Math.random()，保证同一预设每次输出完全一致、可测试、可被导出截图。

const PALETTES = {
  'sci-fi-hud': { kind: 'hud', accent: '#5cc8ff', accent2: '#7c9cff', deep: '#02060f' },
  'sci-fi-orbit': { kind: 'orbit', accent: '#7aa7ff', accent2: '#a78bfa', deep: '#030512' },
  'sci-fi-circuit': { kind: 'circuit', accent: '#4fe3d0', accent2: '#5cc8ff', deep: '#020a0e' },
  'sci-fi-red-hud': { kind: 'hud', accent: '#ff4d4d', accent2: '#ff6a3d', deep: '#140306' },
  'sci-fi-red-orbit': { kind: 'orbit', accent: '#ff4f5e', accent2: '#ff8a5c', deep: '#120206' },
  'sci-fi-red-circuit': { kind: 'circuit', accent: '#ff3b30', accent2: '#ff7a45', deep: '#120404' },
  'astro-mars': { kind: 'mars', accent: '#ff7a45', accent2: '#ffb36b', deep: '#140604' },
  'astro-saturn': { kind: 'saturn', accent: '#f0c674', accent2: '#c9a7ff', deep: '#080611' },
  'astro-moon': { kind: 'moon', accent: '#cfd8e8', accent2: '#8fa6c8', deep: '#060911' },
  'astro-comet': { kind: 'comet', accent: '#7ff0ff', accent2: '#c9a7ff', deep: '#030812' },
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
    `<defs><linearGradient id="df-cover-hud-beam" x1="0" y1="0" x2="1" y2="0">`
    + `<stop offset="0" stop-color="${a}" stop-opacity="0"/>`
    + `<stop offset="0.5" stop-color="${a}" stop-opacity="0.22"/>`
    + `<stop offset="1" stop-color="${a2}" stop-opacity="0"/>`
    + '</linearGradient>'
    + `<linearGradient id="df-cover-hud-floor" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="${a}" stop-opacity="0.18"/>`
    + `<stop offset="1" stop-color="${a2}" stop-opacity="0"/>`
    + '</linearGradient>'
    + '<pattern id="df-cover-hud-engine" width="76" height="76" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">'
    + `<path d="M0 38 H76 M38 0 V76" stroke="${a}" stroke-width="1" opacity="0.3"/>`
    + `<path d="M0 0 L76 76" stroke="${a2}" stroke-width="0.8" opacity="0.16"/>`
    + '</pattern></defs>',
  );
  out.push(stars(rng, 84, a, 0.25));
  // 右侧引擎网格与斜向光带：棱角分明的 HUD 面板，不再使用圆形雷达
  out.push('<path d="M900 0 H1600 V900 H1200 L760 240 Z" fill="url(#df-cover-hud-engine)" opacity="0.55"/>');
  out.push('<polygon points="1040,0 1600,0 1600,150 880,620" fill="url(#df-cover-hud-beam)" opacity="0.75"/>');
  out.push(`<polygon points="1220,900 1600,900 1600,680 1360,780" fill="url(#df-cover-hud-floor)" opacity="0.8"/>`);
  out.push(`<g fill="none" stroke="${a}" opacity="0.16">`
    + '<line x1="640" y1="180" x2="1580" y2="180" stroke-dasharray="4 14"/>'
    + '<line x1="640" y1="720" x2="1580" y2="720" stroke-dasharray="4 14"/>'
    + '<line x1="1060" y1="40" x2="1060" y2="860" stroke-dasharray="4 14"/>'
    + '</g>');
  // 右侧 HUD 面板线框（直角 + 斜切角）
  out.push(`<g fill="none" stroke="${a}" opacity="0.3">`
    + '<path d="M1160 108 H1488 L1540 160 V360 H1310 L1270 400"/>'
    + '<path d="M1270 540 H1500 L1540 580 V780 H1360 L1310 730"/>'
    + '<path d="M1080 96 H1130 V300"/>'
    + '</g>');
  out.push(`<g fill="none" stroke="${a2}" opacity="0.5">`
    + '<path d="M1160 108 H1240" stroke-width="3"/>'
    + '<path d="M1540 580 V660" stroke-width="3"/>'
    + '<path d="M1270 540 H1330" stroke-width="2"/>'
    + '</g>');
  // 刻度尺（横竖直线，替代圆环刻度）
  const ticks = ['<g fill="none" stroke="' + a + '" opacity="0.42">'];
  for (let i = 0; i < 24; i++) {
    const y = 110 + i * 28;
    const major = i % 4 === 0;
    ticks.push(`<line x1="1576" y1="${y}" x2="${1576 - (major ? 26 : 14)}" y2="${y}" stroke-width="${major ? 2 : 1}"/>`);
  }
  for (let i = 0; i < 20; i++) {
    const x = 1120 + i * 22;
    const major = i % 5 === 0;
    ticks.push(`<line x1="${x}" y1="52" x2="${x}" y2="${52 + (major ? 20 : 10)}" stroke-width="${major ? 2 : 1}"/>`);
  }
  ticks.push('</g>');
  out.push(ticks.join(''));
  // 右下数据柱状图
  const bars = ['<g fill="' + a + '">'];
  for (let i = 0; i < 10; i++) {
    const h = 18 + Math.round(rng() * 62);
    bars.push(`<rect x="${1392 + i * 18}" y="${860 - h}" width="8" height="${h}" opacity="${r2(0.25 + rng() * 0.45)}"/>`);
  }
  bars.push('</g>');
  out.push(bars.join(''));
  // 节点用菱形标记
  out.push(`<g fill="${a}" opacity="0.8">`
    + '<rect x="1154" y="102" width="12" height="12" transform="rotate(45 1160 108)"/>'
    + `<rect x="1594" y="674" width="10" height="10" transform="rotate(45 1600 680)" fill="${a2}"/>`
    + '</g>');
  out.push(`<g fill="none" stroke="${a}" opacity="0.22">`
    + '<path d="M740 252 H900 V112"/>'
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
    + `<stop offset="1" stop-color="${palette.deep}" stop-opacity="0.98"/>`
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

function marsScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('mars')];
  out.push(
    `<defs><radialGradient id="df-cover-mars-body" cx="32%" cy="28%" r="80%">`
    + `<stop offset="0" stop-color="${a2}" stop-opacity="0.95"/>`
    + `<stop offset="0.48" stop-color="${a}" stop-opacity="0.8"/>`
    + `<stop offset="1" stop-color="${palette.deep}" stop-opacity="0.98"/>`
    + '</radialGradient>'
    + `<linearGradient id="df-cover-mars-haze" x1="0" y1="0" x2="1" y2="0">`
    + `<stop offset="0" stop-color="${a}" stop-opacity="0"/>`
    + `<stop offset="0.5" stop-color="${a}" stop-opacity="0.18"/>`
    + `<stop offset="1" stop-color="${a2}" stop-opacity="0"/>`
    + '</linearGradient></defs>',
  );
  out.push(stars(rng, 110, a2, 0.2));
  out.push(`<circle cx="1270" cy="600" r="360" fill="url(#df-cover-mars-body)"/>`);
  out.push(`<circle cx="1270" cy="600" r="360" fill="none" stroke="${a}" stroke-width="2" opacity="0.55"/>`);
  const craters = [
    [1130, 440, 56], [1400, 500, 42], [1260, 720, 64], [1030, 690, 36],
    [1480, 720, 28], [1180, 820, 30], [1360, 330, 24], [1530, 590, 20],
  ];
  out.push('<g fill="none" stroke="' + a2 + '" opacity="0.32">');
  for (const [cx, cy, r] of craters) {
    out.push(`<circle cx="${cx}" cy="${cy}" r="${r}" stroke-width="2"/>`);
    out.push(`<ellipse cx="${cx + r * 0.08}" cy="${cy + r * 0.06}" rx="${r * 0.82}" ry="${r * 0.6}" stroke-width="1" opacity="0.6"/>`);
  }
  out.push('</g>');
  out.push(`<ellipse cx="1270" cy="600" rx="430" ry="120" fill="none" stroke="${a}" stroke-width="2" opacity="0.35" transform="rotate(-16 1270 600)"/>`);
  out.push(`<path d="M0 720 C360 620 700 680 1000 560" fill="none" stroke="${a2}" stroke-width="2" opacity="0.28"/>`);
  out.push(`<path d="M760 0 H1600 V900 H1320 L900 300 Z" fill="url(#df-cover-mars-haze)" opacity="0.6"/>`);
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

function saturnScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('saturn')];
  out.push(
    `<defs><radialGradient id="df-cover-saturn-body" cx="34%" cy="30%" r="78%">`
    + `<stop offset="0" stop-color="${a2}" stop-opacity="0.92"/>`
    + `<stop offset="0.5" stop-color="${a}" stop-opacity="0.78"/>`
    + `<stop offset="1" stop-color="${palette.deep}" stop-opacity="0.98"/>`
    + '</radialGradient></defs>',
  );
  out.push(stars(rng, 120, a, 0.22));
  out.push(`<g transform="rotate(-18 1240 560)">`);
  out.push(`<ellipse cx="1240" cy="560" rx="520" ry="128" fill="none" stroke="${a}" stroke-width="22" opacity="0.24"/>`);
  out.push(`<ellipse cx="1240" cy="560" rx="590" ry="148" fill="none" stroke="${a2}" stroke-width="6" opacity="0.42"/>`);
  out.push(`<circle cx="1240" cy="560" r="260" fill="url(#df-cover-saturn-body)"/>`);
  out.push(`<circle cx="1240" cy="560" r="260" fill="none" stroke="${a}" stroke-width="2" opacity="0.6"/>`);
  out.push(`<path d="M1010 520 C1120 480 1360 480 1470 520" fill="none" stroke="${a2}" stroke-width="10" opacity="0.2"/>`);
  out.push(`<path d="M1000 600 C1130 640 1350 640 1480 600" fill="none" stroke="${a}" stroke-width="8" opacity="0.18"/>`);
  out.push(`<path d="M600 560 A640 165 0 0 1 1400 530" fill="none" stroke="${a}" stroke-width="8" opacity="0.55"/>`);
  out.push(`</g>`);
  out.push(`<circle cx="1010" cy="820" r="42" fill="${a2}" opacity="0.35"/>`);
  out.push(`<circle cx="1010" cy="820" r="70" fill="none" stroke="${a2}" stroke-width="1.5" opacity="0.3" stroke-dasharray="4 10"/>`);
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

function moonScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('moon')];
  out.push(
    `<defs><radialGradient id="df-cover-moon-body" cx="34%" cy="28%" r="78%">`
    + `<stop offset="0" stop-color="#ffffff" stop-opacity="0.95"/>`
    + `<stop offset="0.45" stop-color="${a}" stop-opacity="0.72"/>`
    + `<stop offset="1" stop-color="${palette.deep}" stop-opacity="0.98"/>`
    + '</radialGradient></defs>',
  );
  out.push(stars(rng, 90, a, 0.24));
  out.push(`<circle cx="1280" cy="520" r="330" fill="url(#df-cover-moon-body)"/>`);
  out.push(`<circle cx="1280" cy="520" r="330" fill="none" stroke="${a}" stroke-width="2" opacity="0.45"/>`);
  const craters = [
    [1160, 380, 54], [1400, 430, 38], [1280, 650, 70], [1080, 600, 32],
    [1460, 640, 44], [1220, 760, 26], [1370, 300, 22], [1500, 520, 18],
  ];
  out.push('<g fill="none" stroke="' + a2 + '" opacity="0.35">');
  for (const [cx, cy, r] of craters) {
    out.push(`<circle cx="${cx}" cy="${cy}" r="${r}" stroke-width="2"/>`);
    out.push(`<path d="M${cx - r * 0.6} ${cy} Q${cx} ${cy - r * 0.45} ${cx + r * 0.6} ${cy}" fill="none" stroke-width="1.2" opacity="0.55"/>`);
  }
  out.push('</g>');
  out.push(`<ellipse cx="1280" cy="520" rx="520" ry="160" fill="none" stroke="${a2}" stroke-width="1.5" opacity="0.26" transform="rotate(-14 1280 520)"/>`);
  out.push(`<circle cx="1790" cy="610" r="16" fill="${a}" opacity="0.8"/>`);
  out.push(`<circle cx="1790" cy="610" r="46" fill="none" stroke="${a}" stroke-width="1.2" opacity="0.35"/>`);
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

function cometScene(rng, palette) {
  const a = palette.accent;
  const a2 = palette.accent2;
  const out = [svgOpen('comet')];
  out.push(
    `<defs><linearGradient id="df-cover-comet-tail" x1="1" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="${a}" stop-opacity="0.85"/>`
    + `<stop offset="0.45" stop-color="${a2}" stop-opacity="0.4"/>`
    + `<stop offset="1" stop-color="${a2}" stop-opacity="0"/>`
    + '</linearGradient>'
    + `<radialGradient id="df-cover-comet-head" cx="50%" cy="50%" r="50%">`
    + `<stop offset="0" stop-color="#ffffff" stop-opacity="0.98"/>`
    + `<stop offset="0.4" stop-color="${a}" stop-opacity="0.85"/>`
    + `<stop offset="1" stop-color="${a}" stop-opacity="0"/>`
    + '</radialGradient></defs>',
  );
  out.push(stars(rng, 130, a, 0.24));
  out.push(`<path d="M1320 320 C1120 430 820 620 320 830 C760 500 1060 350 1320 320 Z" fill="url(#df-cover-comet-tail)" opacity="0.72"/>`);
  out.push(`<path d="M1320 320 C1160 480 900 680 520 850 C900 580 1150 420 1320 320 Z" fill="url(#df-cover-comet-tail)" opacity="0.48"/>`);
  out.push(`<path d="M1320 320 C1180 380 980 500 700 650" fill="none" stroke="${a}" stroke-width="3" opacity="0.55"/>`);
  out.push(`<path d="M1320 320 C1100 460 850 610 560 760" fill="none" stroke="${a2}" stroke-width="2" opacity="0.4" stroke-dasharray="8 14"/>`);
  out.push(`<circle cx="1330" cy="315" r="74" fill="url(#df-cover-comet-head)"/>`);
  out.push(`<circle cx="1330" cy="315" r="26" fill="#ffffff" opacity="0.85"/>`);
  out.push(`<circle cx="1330" cy="315" r="120" fill="none" stroke="${a}" stroke-width="1.5" opacity="0.3" stroke-dasharray="3 12"/>`);
  const rocks = [[1450, 620, 5], [1080, 430, 4], [900, 250, 3], [1510, 180, 4], [760, 720, 3]];
  out.push('<g fill="' + a2 + '">');
  for (const [x, y, r] of rocks) out.push(`<circle cx="${x}" cy="${y}" r="${r}" opacity="0.6"/>`);
  out.push('</g>');
  out.push(cornerBrackets(a, 34, 92));
  out.push('</svg>');
  return out.join('');
}

/**
 * 生成封面场景内联 SVG。
 * @param {string} preset 预设名（科幻 6 套 + 天文 4 套）
 * @returns {string} SVG 字符串；未知预设或图片背景返回空字符串
 */
export function buildCoverScene(preset) {
  const key = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const palette = PALETTES[key];
  if (!palette) return '';
  const rng = makeRng(hashSeed(key));
  if (palette.kind === 'hud') return hudScene(rng, palette);
  if (palette.kind === 'orbit') return orbitScene(rng, palette);
  if (palette.kind === 'circuit') return circuitScene(rng, palette);
  if (palette.kind === 'mars') return marsScene(rng, palette);
  if (palette.kind === 'saturn') return saturnScene(rng, palette);
  if (palette.kind === 'moon') return moonScene(rng, palette);
  return cometScene(rng, palette);
}
