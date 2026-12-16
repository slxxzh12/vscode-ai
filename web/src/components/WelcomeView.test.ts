// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mountC } from '../test-utils';
import WelcomeView from './WelcomeView.vue';
import { MINI_TOOLS } from '../tools/catalog';

function mount() { return mountC(WelcomeView); }

describe('WelcomeView', () => {
  it('渲染主按钮与工具卡片', () => {
    const w = mount();
    expect(w.find('.wprimary').exists()).toBe(true);
    expect(w.findAll('.tcard')).toHaveLength(MINI_TOOLS.length);
  });

  it('点主按钮 emit new-agent', async () => {
    const w = mount();
    await w.find('.wprimary').trigger('click');
    expect(w.emitted('new-agent')).toHaveLength(1);
  });

  it('点工具卡片 emit open-tool 带 id', async () => {
    const w = mount();
    const tile = w.findAll('.tcard').find((x) => x.find('.ticon').text() === '🧾');
    expect(tile).toBeTruthy();
    await tile!.trigger('click');
    expect(w.emitted('open-tool')?.[0]).toEqual(['yaml']);
  });

  it('右侧展示最近会话，点击 emit open-session', async () => {
    const sessions = [
      { id: 's1', name: '会话一', updatedAt: Date.now(), running: true, cwd: 'D:/work/a' },
      { id: 's2', name: '会话二', updatedAt: 1000, running: false, cwd: 'D:/work/b' },
    ];
    const w = mountC(WelcomeView, { props: { sessions } });
    const rows = w.findAll('.wrrow');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.wrname').text()).toBe('会话一');
    await rows[0].trigger('click');
    expect(w.emitted('open-session')?.[0]?.[0]).toMatchObject({ id: 's1', name: '会话一' });
  });

  it('关闭最近会话面板不记录关闭状态，重新挂载后重新显示', async () => {
    sessionStorage.clear();
    localStorage.clear();
    const w = mountC(WelcomeView);
    expect(w.find('.wrecent').exists()).toBe(true);
    await w.find('.wrclose').trigger('click');
    expect(w.find('.wrecent').exists()).toBe(false);
    expect(sessionStorage.getItem('df:welcome:recent-closed')).toBe(null);
    expect(localStorage.getItem('df:welcome:recent-closed')).toBe(null);
    const w2 = mountC(WelcomeView);
    expect(w2.find('.wrecent').exists()).toBe(true);
  });
});
