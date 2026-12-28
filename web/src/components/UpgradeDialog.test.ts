// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mountC } from '../test-utils';
import UpgradeDialog from './UpgradeDialog.vue';

describe('UpgradeDialog', () => {
  it('提供立即升级与去下载，小字入口可关闭/不再提示/以后不再检查', async () => {
    const w = mountC(UpgradeDialog, { props: { open: true, current: 'v1', latest: 'v2', downloadUrl: 'http://x/win.zip' } });
    expect(w.text()).toContain('v2');
    expect(w.find('a.ulink').attributes('href')).toBe('http://x/win.zip');
    expect(w.find('.upg-now').text().trim().length).toBeGreaterThan(0);
    await w.find('.upg-now').trigger('click');
    await w.find('.upg-go').trigger('click');
    await w.find('.upg-close').trigger('click');
    await w.find('.upg-skip').trigger('click');
    await w.find('.upg-disable').trigger('click');
    expect(w.emitted('upgrade')).toHaveLength(1);
    expect(w.emitted('go')).toHaveLength(1);
    expect(w.emitted('close')).toHaveLength(1);
    expect(w.emitted('skip')).toHaveLength(1);
    expect(w.emitted('disable-check')).toHaveLength(1);
  });

  it('canUpgrade=false 时立即升级禁用并显示提示', async () => {
    const w = mountC(UpgradeDialog, {
      props: { open: true, current: 'v1', latest: 'v2', downloadUrl: '', canUpgrade: false, upgradeTip: '仅绿色包支持' },
    });
    const btn = w.find('.upg-now');
    expect(btn.attributes('disabled')).toBeDefined();
    expect(btn.attributes('title')).toBe('仅绿色包支持');
    await btn.trigger('click');
    expect(w.emitted('upgrade')).toBeUndefined();
  });

  it('open=false 不渲染', () => {
    const w = mountC(UpgradeDialog, { props: { open: false, current: 'v1', latest: 'v2', downloadUrl: '' } });
    expect(w.find('.ep-box').exists()).toBe(false);
  });
});
