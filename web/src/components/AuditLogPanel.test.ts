// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import AuditLogPanel from './AuditLogPanel.vue';

function ok(payload: unknown) { return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }; }

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('AuditLogPanel', () => {
  it('拉取 /api/audit/logs 并展示操作人、动作与结果', async () => {
    const fn = vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/audit/logs')) return ok({
        logs: [
          { ts: 1700000000000, actor: { employeeId: 'E1', username: 'alice', via: 'embed' }, ip: '10.0.0.2', action: 'POST /api/pipeline/config', target: { type: 'api', id: '/api/pipeline/config', name: '' }, result: 'ok' },
          { ts: 1700000001000, actor: { employeeId: 'E2', username: 'bob', via: 'local' }, ip: '127.0.0.1', action: 'POST /api/pipeline/upload-plan', target: { type: 'api', id: '/api/pipeline/upload-plan', name: 'US1' }, result: 'error', error: 'bad-us' },
        ],
        total: 2, page: 1, pageSize: 20,
      });
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(AuditLogPanel, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const text = w.text();
    expect(text).toContain('alice');
    expect(text).toContain('POST /api/pipeline/config');
    expect(text).toContain('10.0.0.2');
    w.unmount();
  });
});
