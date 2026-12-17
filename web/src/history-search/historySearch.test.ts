// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { tokenizeQuery, filterHistoryMessages, highlightText, sortMessagesByTimeDesc } from './historySearch';
import type { HistoryMessage } from '../useMessageHistory';

const msg = (text: string, extra: Partial<HistoryMessage> = {}): HistoryMessage => ({ text, ts: 1, ...extra });

describe('historySearch', () => {
  it('分词支持中英文与多关键词', () => {
    expect(tokenizeQuery('  Hello  世界 ')).toEqual(['hello', '世界']);
    expect(tokenizeQuery('历史消息')).toEqual(expect.arrayContaining(['历史']));
  });

  it('多 token 全部命中才匹配，且大小写不敏感', () => {
    const list = [
      msg('Fix the Build failure'),
      msg('fix build and test'),
      msg('build only'),
    ];
    const out = filterHistoryMessages(list, 'fix build');
    expect(out.map((m) => m.text)).toEqual(['Fix the Build failure', 'fix build and test']);
  });

  it('能搜索到所有消息（不受条数限制）', () => {
    const list = Array.from({ length: 260 }, (_, i) => msg(`消息 ${i}`));
    list.push(msg('藏在最后的历史消息'));
    const out = filterHistoryMessages(list, '最后');
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe('藏在最后的历史消息');
  });

  it('也匹配会话页签名', () => {
    const out = filterHistoryMessages([msg('hello', { tabName: '部署脚本' })], '部署');
    expect(out).toHaveLength(1);
  });

  it('按时间倒序排序（最新在前，缺失 ts 视作 0）', () => {
    const list = [
      msg('old', { ts: 1000 }),
      msg('new', { ts: 3000 }),
      msg('none', { ts: 0 }),
      msg('mid', { ts: 2000 }),
    ];
    expect(sortMessagesByTimeDesc(list).map((m) => m.text)).toEqual(['new', 'mid', 'old', 'none']);
  });

  it('高亮命中片段', () => {
    const segs = highlightText('Hello World', 'world');
    expect(segs.filter((s) => s.hit).map((s) => s.text)).toEqual(['World']);
    expect(segs.map((s) => s.text).join('')).toBe('Hello World');
  });
});
