interface InlineCtx {
  inTableCell: boolean;
}

function escapeMdText(text: string, ctx: InlineCtx): string {
  let out = text.replace(/\u00a0/g, ' ');
  out = out.replace(/([\\`*_\[\]<>~])/g, '\\$1');
  if (ctx.inTableCell) out = out.replace(/\|/g, '\\|');
  return out;
}

function tagOf(node: Node): string {
  return node.nodeType === 1 ? (node as Element).tagName.toUpperCase() : '';
}

function serializeList(el: HTMLElement, ctx: InlineCtx, indent: string): string {
  const ordered = el.tagName.toUpperCase() === 'OL';
  const items = Array.from(el.children).filter((c) => c.tagName.toUpperCase() === 'LI');
  const lines: string[] = [];
  items.forEach((li, idx) => {
    const marker = ordered ? `${idx + 1}. ` : '- ';
    let content = '';
    const nested: HTMLElement[] = [];
    for (const child of Array.from(li.childNodes)) {
      const tag = tagOf(child);
      if (tag === 'UL' || tag === 'OL') nested.push(child as HTMLElement);
      else content += serializeNode(child, ctx);
    }
    content = content.replace(/\n+$/, '');
    const contentLines = content.split('\n');
    lines.push(`${indent}${marker}${contentLines[0] || ''}`);
    for (let i = 1; i < contentLines.length; i++) lines.push(`${indent}  ${contentLines[i]}`);
    for (const sub of nested) {
      const subMd = serializeList(sub, ctx, `${indent}  `);
      if (subMd) lines.push(subMd);
    }
  });
  return lines.join('\n');
}

function serializeNode(node: Node, ctx: InlineCtx): string {
  if (node.nodeType === 3) return escapeMdText((node as Text).data || '', ctx);
  if (node.nodeType !== 1) return '';
  const el = node as HTMLElement;
  const tag = el.tagName.toUpperCase();

  if (tag === 'BR') return ctx.inTableCell ? ' ' : '  \n';
  if (tag === 'DIV' || tag === 'P') {
    const inner = serializeNodes(el, ctx).replace(/\n+$/, '');
    if (!inner) return '';
    return (ctx.inTableCell ? ' ' : '\n') + inner;
  }
  if (tag === 'STRONG' || tag === 'B') {
    const inner = serializeNodes(el, ctx);
    return inner ? `**${inner}**` : '';
  }
  if (tag === 'EM' || tag === 'I') {
    const inner = serializeNodes(el, ctx);
    return inner ? `*${inner}*` : '';
  }
  if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
    const inner = serializeNodes(el, ctx);
    return inner ? `~~${inner}~~` : '';
  }
  if (tag === 'CODE') {
    const text = (el.textContent || '').replace(/\u00a0/g, ' ');
    if (!text) return '';
    let fenceLen = 1;
    const runs = text.match(/`+/g) || [];
    for (const run of runs) fenceLen = Math.max(fenceLen, run.length + 1);
    const fence = '`'.repeat(fenceLen);
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
  }
  if (tag === 'A') {
    const label = serializeNodes(el, ctx) || escapeMdText(el.textContent || '', ctx);
    const href = el.getAttribute('data-md-href') || el.getAttribute('href') || el.getAttribute('data-md-link') || '';
    if (!href) return label;
    const dest = /[\s()]/.test(href) ? `<${href}>` : href;
    return `[${label}](${dest})`;
  }
  if (tag === 'IMG') {
    const alt = escapeMdText(el.getAttribute('alt') || '', ctx);
    const src = el.getAttribute('data-md-src') || el.getAttribute('src') || '';
    if (!src) return alt;
    const dest = /[\s()]/.test(src) ? `<${src}>` : src;
    const width = el.getAttribute('width');
    const height = el.getAttribute('height');
    let size = '';
    if (width || height) {
      const parts: string[] = [];
      if (width) parts.push(`width=${width}`);
      if (height) parts.push(`height=${height}`);
      size = `{${parts.join(' ')}}`;
    }
    return `![${alt}](${dest})${size}`;
  }
  if (tag === 'UL' || tag === 'OL') {
    const md = serializeList(el, ctx, '');
    return md ? `\n${md}` : '';
  }
  return serializeNodes(el, ctx);
}

function serializeNodes(parent: Node, ctx: InlineCtx): string {
  let out = '';
  for (const child of Array.from(parent.childNodes)) out += serializeNode(child, ctx);
  return out;
}

function splitBlockPrefix(source: string, tag: string): { prefix: string; contPrefix: string } {
  let rest = source;
  let quote = '';
  const q = /^(?: {0,3}> ?)+/.exec(rest);
  if (q) {
    quote = q[0];
    rest = rest.slice(quote.length);
  }
  let list = '';
  const lm = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(rest);
  if (lm) {
    list = lm[0];
    rest = rest.slice(list.length);
  }
  let heading = '';
  const hm = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(rest);
  if (hm && /^H[1-6]$/.test(tag)) {
    heading = hm[0];
    rest = rest.slice(heading.length);
  }
  let contPrefix = quote;
  if (list) contPrefix += ' '.repeat(list.length);
  return { prefix: quote + list + heading, contPrefix };
}

interface FenceInfo {
  openLine: string;
  closeLine: string;
}

function parseFence(source: string): FenceInfo | null {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const first = lines[0] || '';
  const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(first);
  if (!m) return null;
  const char = m[2][0];
  const len = m[2].length;
  const closeRe = new RegExp(`^ {0,3}${char}{${len},}\\s*$`);
  let closeLine = '';
  for (let i = lines.length - 1; i >= 1; i--) {
    if (closeRe.test(lines[i])) {
      closeLine = lines[i];
      break;
    }
  }
  if (!closeLine) closeLine = `${m[1]}${char.repeat(len)}`;
  return { openLine: first, closeLine };
}

function extractTextWithBreaks(el: HTMLElement): string {
  let out = '';
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out += (node as Text).data || '';
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).tagName.toUpperCase();
    if (tag === 'BR') {
      out += '\n';
      return;
    }
    if (tag === 'DIV' || tag === 'P') {
      if (out && !out.endsWith('\n')) out += '\n';
      for (const child of Array.from(node.childNodes)) walk(child);
      if (!out.endsWith('\n')) out += '\n';
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  for (const child of Array.from(el.childNodes)) walk(child);
  return out;
}

function serializeFence(el: HTMLElement, fence: FenceInfo): string {
  const codeEl = (el.querySelector('code') || el) as HTMLElement;
  let text = extractTextWithBreaks(codeEl).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  if (text.endsWith('\n')) text = text.slice(0, -1);
  const body = text ? `${text}\n` : '';
  return `${fence.openLine}\n${body}${fence.closeLine}`;
}

// 把预览里可直接编辑的块 DOM 序列化回 Markdown 源码（保留块前缀与常见行内语法）。
export function serializeEditableBlock(el: HTMLElement, source: string): string {
  const fence = parseFence(source);
  if (fence) return serializeFence(el, fence);
  const tag = el.tagName.toUpperCase();
  const inTableCell = tag === 'TD' || tag === 'TH' || !!el.closest('td, th, .el-table, table');
  const ctx: InlineCtx = { inTableCell };
  let inner = serializeNodes(el, ctx).replace(/\u00a0/g, ' ');
  if (inTableCell) {
    inner = inner.replace(/[\r\n]+/g, ' ').replace(/[ \t]+$/g, '');
  } else {
    inner = inner.replace(/^\n+/, '').replace(/\n+$/, '');
  }
  const { prefix, contPrefix } = splitBlockPrefix(source, tag);
  let firstPrefix = prefix;
  if (/^H[1-6]$/.test(tag) && !prefix.includes('#')) {
    firstPrefix = `${prefix}${'#'.repeat(Number(tag[1]))} `;
  }
  const lines = inner.split('\n');
  const out = lines.map((line, i) => `${i === 0 ? firstPrefix : contPrefix}${line}`).join('\n');
  return inTableCell ? out.trim() : out.replace(/\n+$/, '');
}
