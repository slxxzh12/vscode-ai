import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/common';
import httpLang from 'highlight.js/lib/languages/http';

hljs.registerLanguage('http', httpLang);

export function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function escapeLang(s) {
  return String(s).replace(/[^a-zA-Z0-9-_+.#]/g, '');
}

const LANG_ALIASES = {
  jsonc: 'json',
  json5: 'json',
};

function looksLikeSql(text) {
  return /\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX|VIEW|DATABASE)|ALTER\s+TABLE|DROP\s+TABLE|WITH)\b/i.test(text)
    && /\b(?:FROM|WHERE|JOIN|VALUES|SET|INTO|TABLE|SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i.test(text);
}

function autoHighlight(code) {
  const text = String(code || '');
  if (looksLikeSql(text)) {
    return { language: 'sql', value: hljs.highlight(text, { language: 'sql' }).value };
  }
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed);
      return { language: 'json', value: hljs.highlight(text, { language: 'json' }).value };
    } catch { /* not json */ }
  }
  if (/^\s*[A-Za-z0-9_.-]+\s*:\s*(?:$|\S)/m.test(text)
    && !/\b(?:const|let|var|function|def|class|import|return)\b/.test(text)) {
    try {
      return { language: 'yaml', value: hljs.highlight(text, { language: 'yaml' }).value };
    } catch { /* fall through */ }
  }
  const auto = hljs.highlightAuto(text, [
    'javascript', 'typescript', 'python', 'java', 'go', 'rust', 'c', 'cpp', 'csharp',
    'php', 'ruby', 'xml', 'css', 'bash', 'shell', 'diff', 'plaintext',
  ]);
  return { language: auto.language || 'plaintext', value: auto.value };
}

function highlightCode(code, lang) {
  try {
    const rawLang = String(lang || '').trim().split(/\s+/)[0].toLowerCase();
    const resolved = LANG_ALIASES[rawLang] || rawLang;
    if (resolved && hljs.getLanguage(resolved)) {
      return `<pre class="hljs"><code class="hljs language-${escapeLang(resolved)}">${hljs.highlight(code, { language: resolved }).value}</code></pre>`;
    }
    // 未标注语言或语言未知（如源码、SQL、接口设计片段）时自动识别语法并高亮。
    const auto = autoHighlight(code);
    return `<pre class="hljs"><code class="hljs language-${escapeLang(auto.language)}">${auto.value}</code></pre>`;
  } catch {
    return '';
  }
}

const TABLE_DIRECTIVE = /^\s*<!--\s*(df-table|table-width)\b([^>]*)-->\s*$/i;
const TABLE_WIDTH_VALUE = /^(?:\d+(?:\.\d+)?(?:px|%|em|rem|vw|vh|ch|pt|cm|mm|in)|auto|fit-content|max-content|min-content)$/i;
const COLOR_PRESETS = {
  blue: '#1e40af',
  darkblue: '#172554',
  'dark-blue': '#172554',
  gray: '#4b5563',
  grey: '#4b5563',
  darkred: '#7f1d1d',
  'dark-red': '#7f1d1d',
  red: '#b91c1c',
  green: '#15803d',
  orange: '#c2410c',
  purple: '#6b21a8',
  black: '#111827',
  white: '#ffffff',
};
const COLOR_VALUE = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|hsla?\(\s*\d{1,3}(?:deg)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\))$/i;
const IMAGE_SIZE_ATTRS = /(?:^|[\s,;])(width|height)\s*=\s*([0-9]+(?:\.[0-9]+)?(?:px|%)?)/gi;

function normalizeColor(value) {
  const s = String(value || '').trim().toLowerCase();
  if (COLOR_PRESETS[s]) return COLOR_PRESETS[s];
  if (COLOR_VALUE.test(s)) return s;
  return null;
}

function contrastColor(bg) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(bg || ''));
  if (!m) return '#ffffff';
  let h = m[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#111827' : '#ffffff';
}

function parseTableDirective(text) {
  const m = TABLE_DIRECTIVE.exec(String(text || ''));
  if (!m) return null;
  if (m[1].toLowerCase() === 'table-width') {
    const wm = /^\s*[:=]\s*(\S+)\s*$/i.exec(m[2] || '');
    const width = wm && TABLE_WIDTH_VALUE.test(wm[1]) ? wm[1] : null;
    return width ? { width } : null;
  }
  const out = {};
  const re = /(?:^|\s)([a-z-]+)\s*=\s*("([^"]*)"|'([^']*)'|(\S+))/gi;
  let am;
  while ((am = re.exec(m[2] || ''))) {
    const key = am[1].toLowerCase();
    const value = (am[3] ?? am[4] ?? am[5] ?? '').trim();
    if (!value) continue;
    if (key === 'width' && TABLE_WIDTH_VALUE.test(value)) out.width = value;
    else if (key === 'head-bg' || key === 'header-bg') {
      const color = normalizeColor(value);
      if (color) out.headBg = color;
    } else if (key === 'head-color' || key === 'header-color') {
      const color = normalizeColor(value);
      if (color) out.headColor = color;
    }
  }
  if (!out.width && !out.headBg && !out.headColor) return null;
  if (out.headBg && !out.headColor) out.headColor = contrastColor(out.headBg);
  return out;
}

function parseImageSize(text) {
  const out = {};
  IMAGE_SIZE_ATTRS.lastIndex = 0;
  let m;
  while ((m = IMAGE_SIZE_ATTRS.exec(String(text || '')))) {
    out[m[1].toLowerCase()] = m[2].replace(/px$/i, '');
  }
  return Object.keys(out).length ? out : null;
}

// —— 源码偏移（sourcePos）：给渲染结果打绝对字符偏移，供分栏编辑做 DOM↔源码映射 ——
const SOURCE_POS_BLOCK_OPEN = new Set([
  'paragraph_open',
  'heading_open',
  'blockquote_open',
  'bullet_list_open',
  'ordered_list_open',
  'list_item_open',
  'table_open',
  'thead_open',
  'tbody_open',
  'tr_open',
]);

function lineStartOffsets(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function unescapedPipeIndices(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '|') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 === 1) continue;
    out.push(i);
  }
  return out;
}

function trimRange(text, from, to) {
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  return { from, to };
}

// 解析单行表格的每个单元格内容范围（相对行首），跳过转义 `\|` 与首尾装饰竖线
function cellRangesInLine(src, lineFrom, lineTo) {
  const text = src.slice(lineFrom, lineTo);
  const pipes = unescapedPipeIndices(text);
  if (!pipes.length) return null;
  const first = pipes[0];
  const last = pipes[pipes.length - 1];
  const leading = text.slice(0, first).trim() === '';
  const trailing = text.slice(last + 1).trim() === '';
  const startPos = leading ? first : -1;
  const endPos = trailing ? last : text.length;
  const bounds = [startPos];
  for (const p of pipes) if (p > startPos && p < endPos) bounds.push(p);
  bounds.push(endPos);
  const ranges = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const r = trimRange(text, bounds[i] + 1, bounds[i + 1]);
    ranges.push({ from: lineFrom + r.from, to: lineFrom + r.to });
  }
  return ranges;
}

function installSourcePos(md) {
  md.core.ruler.push('df_source_pos', (state) => {
    const opt = state.env && state.env.opt;
    if (!opt || !opt.sourcePos) return;
    const src = state.src;
    const starts = lineStartOffsets(src);
    const lineCount = starts.length;
    const lineEnd = (i) => (i < lineCount ? starts[i] : src.length);
    const tokens = state.tokens;

    for (const tk of tokens) {
      if (!tk.map || tk.hidden) continue;
      const t = tk.type;
      const isBlockOpen = SOURCE_POS_BLOCK_OPEN.has(t);
      const isLeaf = t === 'fence' || t === 'code_block' || t === 'hr' || t === 'html_block';
      if (!isBlockOpen && !isLeaf) continue;
      tk.attrSet('data-src-from', String(starts[tk.map[0]]));
      tk.attrSet('data-src-to', String(lineEnd(tk.map[1])));
    }

    // 表格单元格：tr_open.map 给出各自行号，按未转义 `|` 拆分出每格内容范围
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'table_open' || !tokens[i].map) continue;
      let rowLine = tokens[i].map[0];
      let colIdx = 0;
      let ranges = null;
      for (let j = i + 1; j < tokens.length; j++) {
        const t = tokens[j];
        if (t.type === 'table_close') break;
        if (t.type === 'tr_open') {
          rowLine = t.map ? t.map[0] : rowLine;
          colIdx = 0;
          ranges = null;
          continue;
        }
        if (t.type !== 'th_open' && t.type !== 'td_open') continue;
        if (!ranges) ranges = cellRangesInLine(src, starts[rowLine], lineEnd(rowLine + 1));
        const r = ranges && ranges[colIdx];
        if (r) {
          t.attrSet('data-src-from', String(r.from));
          t.attrSet('data-src-to', String(r.to));
        }
        colIdx++;
      }
    }
  });
}

export function createMarkdown(opts = {}) {
  const md = new MarkdownIt({ html: opts.html === true, linkify: true, highlight: highlightCode });
  md.core.ruler.after('inline', 'df_image_size', (state) => {
    for (const token of state.tokens) {
      if (token.type !== 'inline' || !Array.isArray(token.children)) continue;
      const next = [];
      for (let i = 0; i < token.children.length; i++) {
        const child = token.children[i];
        next.push(child);
        if (child.type !== 'image') continue;
        const tail = token.children[i + 1];
        if (!tail || tail.type !== 'text') continue;
        const m = /^\s*\{([^}]*)\}\s*/.exec(tail.content);
        if (!m) continue;
        const attrs = parseImageSize(m[1]);
        if (!attrs) continue;
        for (const [k, v] of Object.entries(attrs)) child.attrSet(k, v);
        tail.content = tail.content.slice(m[0].length);
        if (!tail.content) i += 1;
      }
      token.children = next;
    }
  });
  md.core.ruler.after('block', 'df_table_style', (state) => {
    const out = [];
    let pending = null;
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i];
      if (token.type === 'html_block') {
        const parsed = parseTableDirective(token.content);
        if (parsed) {
          pending = parsed;
          continue;
        }
        pending = null;
        out.push(token);
        continue;
      }
      if (token.type === 'paragraph_open') {
        const inline = state.tokens[i + 1];
        const close = state.tokens[i + 2];
        if (inline && inline.type === 'inline' && close && close.type === 'paragraph_close') {
          const parsed = parseTableDirective(inline.content);
          if (parsed) {
            pending = parsed;
            i += 2;
            continue;
          }
        }
      }
      if (token.type === 'table_open') {
        if (pending) {
          if (pending.width) token.attrSet('data-md-table-width', pending.width);
          if (pending.headBg) token.attrSet('data-md-table-head-bg', pending.headBg);
          if (pending.headColor) token.attrSet('data-md-table-head-color', pending.headColor);
        }
        pending = null;
        out.push(token);
        continue;
      }
      pending = null;
      out.push(token);
    }
    state.tokens = out;
  });
  // ԭʼ���񵥶����ǣ���ʽֻ������ Markdown ���񣬲�Ӱ�� Element Plus �����ڲ��� <table>
  const defaultTableOpen = md.renderer.rules.table_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrJoin('class', 'md-table');
    const width = tokens[idx].attrGet('data-md-table-width');
    const headBg = tokens[idx].attrGet('data-md-table-head-bg');
    const headColor = tokens[idx].attrGet('data-md-table-head-color');
    const styles = [];
    if (width) styles.push(`width:${width}`, 'max-width:100%');
    if (headBg) styles.push(`--md-table-head-bg:${headBg}`);
    if (headColor) styles.push(`--md-table-head-color:${headColor}`);
    if (styles.length) tokens[idx].attrJoin('style', styles.join(';'));
    return defaultTableOpen(tokens, idx, options, env, self);
  };
  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const parts = (token.info || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (parts[0] === 'mermaid-data') {
      return `<pre class="mermaid-data" data-processed="false">${escapeHtml(token.content)}</pre>\n`;
    }
    if (parts[0] === 'mermaid') {
      const side = parts.includes('row') ? ' mermaid-side' : '';
      return `<pre class="mermaid${side}" data-processed="false">${escapeHtml(token.content)}</pre>\n`;
    }
    const rendered = defaultFence(tokens, idx, options, env, self);
    // 高亮分支会提前返回 <pre class="hljs">，忽略 token 属性；这里补回源码偏移，供预览原地编辑定位代码块。
    const srcAttrs = (token.attrs || [])
      .filter(([k]) => k === 'data-src-from' || k === 'data-src-to')
      .map(([k, v]) => `${k}="${String(v).replace(/"/g, '&quot;')}"`)
      .join(' ');
    if (!srcAttrs || rendered.includes('data-src-from')) return rendered;
    return rendered.replace(/^<pre\b/, `<pre ${srcAttrs}`);
  };
  installSourcePos(md);
  return md;
}

export function isMarkdownFile(name) {
  const s = String(name || '');
  const i = s.lastIndexOf('.');
  if (i <= 0) return false;
  const ext = s.slice(i + 1).toLowerCase();
  return ext === 'md' || ext === 'markdown';
}

export const markdown = createMarkdown();
export const markdownHtml = createMarkdown({ html: true });

export function renderMarkdownHtml(text) {
  return markdown.render(String(text || ''));
}

export function renderMarkdownRawHtml(text) {
  return markdownHtml.render(String(text || ''));
}
