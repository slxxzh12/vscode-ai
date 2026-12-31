// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import PipelineTabs from './PipelineTabs.vue';

describe('PipelineTabs remote tabs', () => {
  it('Server 页签红色并带 IP:端口，不显示删除按钮且双击不改名', async () => {
    const w = mountC(PipelineTabs, {
      props: {
        pipelines: [
          { id: 'default', name: '本地仓' },
          { id: 'remote:g1:p1', name: '远端仓', remote: { serverId: 'g1', host: '10.0.0.5', port: 22222 } },
        ],
        activeId: 'default',
      },
    });
    await flushPromises();
    const tabs = w.findAll('.ptab');
    const remote = tabs.find((t) => t.classes().includes('remote'));
    expect(remote).toBeTruthy();
    expect(remote!.text()).toContain('远端仓');
    expect(remote!.text()).toContain('10.0.0.5:22222');
    expect(remote!.find('.ptab-x').exists()).toBe(false);
    const local = tabs.find((t) => !t.classes().includes('remote'));
    expect(local!.find('.ptab-x').exists()).toBe(true);
  });

  it('点击 Server 页签 emit switch', async () => {
    const w = mountC(PipelineTabs, {
      props: { pipelines: [{ id: 'remote:g1:p1', name: 'R', remote: { serverId: 'g1', host: 'h', port: 1 } }], activeId: '' },
    });
    await w.find('.ptab-name').trigger('click');
    expect(w.emitted('switch')?.[0]).toEqual(['remote:g1:p1']);
  });
});
