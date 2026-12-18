// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import MasterModeView from './MasterModeView.vue';

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}
const NOW = Date.now();

afterEach(() => { vi.unstubAllGlobals(); });

describe('MasterModeView 工作流发布', () => {
  it('在 Server 模式下方上传 zip 并展示各机器工作流任务状态', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('/api/remote/state')) return ok({ enabled: true, expiresAt: null });
      if (u.startsWith('/api/collab/workflow-auto-run')) return ok({ enabled: false });
      if (u.startsWith('/api/collab/workflows/tasks')) return ok({ tasks: [{
        id: 'wt1', name: 'flow.zip', createdAt: NOW, workflows: [{ id: '100_流程', label: '流程' }],
        targets: [
          { machineId: 'm1', label: 'alice@1.1.1.1:22222', username: 'alice', status: 'done', finishedAt: NOW },
          { machineId: 'm2', label: 'bob@2.2.2.2:22222', username: 'bob', status: 'offline', error: null },
        ],
      }] });
      if (u.startsWith('/api/collab/workflows/publish') && init?.method === 'POST') {
        return ok({ code: 'ok', task: { id: 'wt2', workflowIds: ['100_流程'] } });
      }
      return ok({});
    }));
    const w = mountC(MasterModeView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const uploadBtn = w.findAll('button').find((b) => b.text().trim() === t('wfpub.upload'));
    expect(uploadBtn).toBeTruthy();
    const rows = w.findAll('tr');
    expect(rows.some((r) => r.text().includes('流程') && r.text().includes(t('wfpub.status_done')))).toBe(true);
    expect(rows.some((r) => r.text().includes('bob') && r.text().includes(t('wfpub.status_offline')))).toBe(true);

    const input = w.find('input[type="file"]');
    const file = new File(['zip'], 'new-flow.zip', { type: 'application/zip' });
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
    await input.trigger('change');
    await flushPromises();
    expect(w.text()).toContain(t('wfpub.published', { name: 'new-flow.zip', n: 1 }));
    w.unmount();
  });
});
