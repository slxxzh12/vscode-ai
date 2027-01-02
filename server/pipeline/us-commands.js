import fs from 'node:fs';
import path from 'node:path';

export const COMMAND_FIELDS = ['test', 'build', 'package'];
export const PLAN_DOC = '\u65b9\u6848\u8bbe\u8ba1.md';
export const REQ_DOC = '01-\u9700\u6c42\u5206\u6790.md';
export const BUILD_DOC = '05-\u6784\u5efa\u53d1\u5e03.md';

function cleanCommand(v) {
  const raw = typeof v === 'string' ? v : '';
  const lines = raw.split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#'));
  return lines.length === 1 ? lines[0] : lines.join(' && ');
}

function fieldOfHeading(title) {
  const t = String(title || '').trim();
  if (/(\u6253\u5305|package)/i.test(t)) return 'package';
  if (/(\u6d4b\u8bd5|test)/i.test(t)) return 'test';
  if (/(\u6784\u5efa|build)/i.test(t)) return 'build';
  return '';
}

function parseSections(md) {
  const out = {};
  const lines = String(md || '').split(/\r?\n/);
  let field = '';
  let inFence = false;
  let fenceLang = '';
  let buf = [];
  const flush = () => {
    if (!field || !buf.length) return;
    const text = cleanCommand(buf.join('\n'));
    if (text && !out[field]) out[field] = text;
  };
  for (const line of lines) {
    const h = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!inFence && h) {
      flush();
      buf = [];
      field = fieldOfHeading(h[1]);
      continue;
    }
    if (!field) continue;
    if (!inFence) {
      const open = /^\s*```([A-Za-z0-9_-]*)\s*$/.exec(line);
      if (open) { inFence = true; fenceLang = open[1] || ''; buf = []; }
      continue;
    }
    if (/^\s*```\s*$/.test(line)) {
      inFence = false;
      fenceLang = '';
      const text = cleanCommand(buf.join('\n'));
      if (text && !out[field]) out[field] = text;
      buf = [];
      continue;
    }
    buf.push(line);
  }
  return out;
}

function parsePlanJsonBlocks(md) {
  const out = {};
  const re = /```json\s*([\s\S]*?)```/gi;
  let m;
  while ((m = re.exec(String(md || '')))) {
    try {
      const obj = JSON.parse(m[1]);
      if (!obj || typeof obj !== 'object') continue;
      for (const f of COMMAND_FIELDS) {
        if (!out[f] && typeof obj[f] === 'string' && obj[f].trim()) out[f] = cleanCommand(obj[f]);
      }
    } catch { /* ignore bad block */ }
  }
  return out;
}

function parseFrontmatter(md) {
  const out = {};
  const text = String(md || '').replace(/^\uFEFF/, '');
  if (!/^---\s*\r?\n/.test(text)) return out;
  const end = text.search(/\r?\n---\s*(?:\r?\n|$)/);
  if (end < 0) return out;
  const head = text.slice(text.indexOf('\n') + 1, end);
  for (const line of head.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (!COMMAND_FIELDS.includes(key)) continue;
    out[key] = cleanCommand(m[2].replace(/^["']|["']$/g, ''));
  }
  return out;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

// 从方案目录提取 test/build/package 命令：
// pipeline.json（最高优先）→ 方案设计.md → 01-需求分析.md 前置元数据 → 05-构建发布.md。
export function extractUsCommands(usDir) {
  const dir = String(usDir || '').trim();
  const commands = { test: '', build: '', package: '' };
  const apply = (src, force = false) => {
    if (!src || typeof src !== 'object') return;
    for (const f of COMMAND_FIELDS) {
      const v = cleanCommand(src[f]);
      if (v && (force || !commands[f])) commands[f] = v;
    }
  };
  if (dir) {
    const buildDoc = readText(path.join(dir, BUILD_DOC));
    apply(parseSections(buildDoc));
    const planDoc = readText(path.join(dir, PLAN_DOC));
    apply(parseSections(planDoc));
    apply(parsePlanJsonBlocks(planDoc));
    apply(parseFrontmatter(readText(path.join(dir, REQ_DOC))));
    const pj = readText(path.join(dir, 'pipeline.json'));
    if (pj.trim()) {
      try { apply(JSON.parse(pj), true); } catch { /* ignore bad pipeline.json */ }
    }
  }
  if (!commands.test) return { error: 'missing_test', commands };
  if (!commands.build) return { error: 'missing_build', commands };
  return { commands };
}
