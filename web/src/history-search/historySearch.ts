import type { HistoryMessage } from '../useMessageHistory';

export interface HighlightSeg {
  text: string;
  hit: boolean;
}

interface SegmenterLike {
  segment(input: string): Iterable<{ segment: string }>;
}

type SegmenterCtor = new (locale?: string, options?: { granularity?: 'word' | 'sentence' | 'grapheme' }) => SegmenterLike;

function getSegmenter(): SegmenterLike | null {
  const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (!Ctor) return null;
  try {
    return new Ctor('zh-CN', { granularity: 'word' });
  } catch {
    return null;
  }
}

// 按空白分词，再对每段做中文/英文词级切分（Intl.Segmenter），
// 没有 Segmenter 时退化为整段匹配。返回去重后的小写 token 列表。
export function tokenizeQuery(query: string): string[] {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return [];
  const parts = raw.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  const seg = getSegmenter();
  for (const part of parts) {
    let added = false;
    if (seg) {
      try {
        for (const s of seg.segment(part)) {
          const tok = String(s.segment || '').trim().toLowerCase();
          if (tok) { out.push(tok); added = true; }
        }
      } catch { /* fall back to whole part */ }
    }
    if (!added) out.push(part);
  }
  return [...new Set(out)];
}

export function sortMessagesByTimeDesc(messages: HistoryMessage[]): HistoryMessage[] {
  return [...messages].sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
}

export function filterHistoryMessages(messages: HistoryMessage[], query: string): HistoryMessage[] {
  const tokens = tokenizeQuery(query);
  if (!tokens.length) return messages;
  return messages.filter((m) => {
    const hay = `${m.text || ''}\n${m.tabName || ''}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

export function highlightText(text: string, query: string): HighlightSeg[] {
  const source = String(text || '');
  const tokens = tokenizeQuery(query);
  if (!source || !tokens.length) return [{ text: source, hit: false }];
  const hay = source.toLowerCase();
  const marks = new Array<boolean>(source.length).fill(false);
  for (const tok of tokens) {
    if (!tok) continue;
    let from = 0;
    for (;;) {
      const i = hay.indexOf(tok, from);
      if (i < 0) break;
      const end = Math.min(i + tok.length, marks.length);
      for (let k = i; k < end; k++) marks[k] = true;
      from = i + tok.length;
    }
  }
  const out: HighlightSeg[] = [];
  let start = 0;
  while (start < source.length) {
    const hit = marks[start];
    let end = start + 1;
    while (end < source.length && marks[end] === hit) end++;
    out.push({ text: source.slice(start, end), hit });
    start = end;
  }
  return out.length ? out : [{ text: source, hit: false }];
}
