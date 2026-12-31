// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { withEmbedToken, embedTargetValue, embedTokenValue, resetEmbedStateForTest } from './embed';

describe('embed helpers', () => {
  it('withEmbedToken 为同源请求附加 X-DF-Token，跨域不附加', () => {
    const same = withEmbedToken('/api/pipeline/pipelines', undefined, 'tok1');
    const h1 = same.init?.headers as Headers;
    expect(h1.get('X-DF-Token')).toBe('tok1');
    const cross = withEmbedToken('http://other:22222/api/x', undefined, 'tok1');
    expect(cross.init).toBeUndefined();
  });

  it('嵌入授权消息仅接受来自 window.parent 且带 token 的消息', () => {
    resetEmbedStateForTest();
    expect(embedTokenValue()).toBe('');
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'df-embed-auth', token: 't1', target: { tab: 'docs', pipelineId: 'p1' } }, source: window }));
    expect(embedTokenValue()).toBe('');
    expect(embedTargetValue()).toBeNull();
  });
});
