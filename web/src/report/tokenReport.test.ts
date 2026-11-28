import { describe, it, expect } from 'vitest';
import { buildTokenReport, TOKEN_REPORT_NAME } from './tokenReport';

describe('buildTokenReport', () => {
  const md = buildTokenReport({
    enabled: true,
    address: 'http://10.0.0.9:22222',
    usageRows: [
      { machineId: 'm1', name: 'PC-1', input: 10, output: 20, cacheRead: 30, cacheWrite: 40, messages: 50, chatMessages: 60, at: Date.UTC(2026, 0, 31, 10, 0) },
    ],
    usageTotals: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, messages: 50, chatMessages: 60 },
    sessions: [{ userId: 'u1', userName: 'Alice', projectId: 'proj', sessionId: 's1', tabName: 'tab', messages: 5, chars: 90, lastTs: Date.UTC(2026, 0, 31, 9, 0) }],
    months: [{ userId: 'u1', userName: 'Alice', month: '2026-01', messages: 5, chars: 90 }],
    generatedAt: Date.UTC(2026, 0, 31, 10, 0),
  });

  it('默认文件名为 token-report.md', () => {
    expect(TOKEN_REPORT_NAME).toBe('token-report.md');
  });

  it('包含标题与生成时间', () => {
    expect(md.startsWith('# ')).toBe(true);
    expect(md).toContain('2026-01-31');
  });

  it('包含各机器用量行', () => {
    expect(md).toContain('PC-1');
    expect(md).toContain('| 10 |');
    expect(md).toContain('| 60 |');
  });

  it('包含会话与月度数据', () => {
    expect(md).toContain('Alice');
    expect(md).toContain('proj');
    expect(md).toContain('2026-01');
  });

  it('无 session/month 时不输出对应表', () => {
    const bare = buildTokenReport({
      enabled: false,
      usageRows: [],
      usageTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0, chatMessages: 0 },
      generatedAt: Date.UTC(2026, 0, 31),
    });
    expect(bare).not.toContain('| 2026-01 |');
  });
});
