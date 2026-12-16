// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import HistoryList from './HistoryList.vue';

type Entry = { projectId: string; path: string; name: string; projName: string; ts: number };
const entry = (over: Partial<Entry> = {}): Entry => ({ projectId: 'p', path: 'a.ts', name: 'a.ts', projName: 'Proj', ts: new Date(2026, 8, 10, 10, 0, 0).getTime(), ...over });

function mount(over: Record<string, unknown> = {}) {
  return mountC(HistoryList, {
    props: { items: [], tab: 'files', messages: [], ...over },
    global: { plugins: [ElementPlus] },
  });
}

describe('HistoryList', () => {
  it('文件页签：空态、日期分隔、全部平铺，点击打开/删除', async () => {
    const w = mount({ items: [] });
    expect(w.find('.empty').text()).toBeTruthy();

    const items = [
      entry({ name: 'b.ts', path: 'b.ts', ts: new Date(2026, 8, 9, 9, 0, 0).getTime() }),
      entry({ name: 'a.ts', path: 'src/a.ts', ts: new Date(2026, 8, 10, 10, 0, 0).getTime() }),
      entry({ projectId: 'p2', path: 'x.md', name: 'x.md', projName: 'Other', ts: new Date(2026, 8, 10, 11, 0, 0).getTime() }),
    ];
    const w2 = mount({ items });
    await w2.vm.$nextTick();
    expect(w2.findAll('.gname')).toHaveLength(0);
    expect(w2.findAll('.daysep')).toHaveLength(2);   // 09-10 / 09-09
    const rows = w2.findAll('.row');
    expect(rows).toHaveLength(3);
    expect(rows[0].find('.sub').text()).toContain('Other');
    await rows[0].trigger('click');
    expect(w2.emitted('open')).toHaveLength(1);
    await rows[0].find('.x').trigger('click');
    expect(w2.emitted('remove')?.[0]).toEqual(['p2', 'x.md']);
  });

  it('搜索过滤与无命中提示', async () => {
    const w = mount({ items: [entry({ name: 'zeta.ts' })] });
    await w.find('.searchinput').setValue('nope');
    expect(w.find('.empty').text()).toBeTruthy();
    await w.find('.searchinput').setValue('zeta');
    expect(w.findAll('.row')).toHaveLength(1);
  });

  it('消息搜索：除了文字，会话名也能命中', async () => {
    const messages = [
      { text: 'hello world', ts: 100, sessionId: 's1', tabName: '登录修复' },
      { text: 'other text', ts: 200, sessionId: 's2', tabName: '购物车' },
    ];
    const w = mount({ tab: 'messages', filter: false, messages });
    await w.vm.$nextTick();
    await w.find('.searchinput').setValue('登录');
    expect(w.findAll('.mrow')).toHaveLength(1);
    expect(w.find('.mrow .mtext').text()).toBe('hello world');
  });

  it('清空按钮在文件页签 emit clear', async () => {
    const w = mount({ items: [entry()] });
    await w.find('.clear').trigger('click');
    expect(w.emitted('clear')).toHaveLength(1);
  });

  it('页签切换 emit update:tab（消息 / 目录 / 最近文件 三个页签）', async () => {
    const w = mount();
    const items = w.findAll('.el-tabs__item');
    expect(items).toHaveLength(3);
    await items[0].trigger('click');
    expect(w.emitted('update:tab')?.[0]).toEqual(['messages']);
    await items[1].trigger('click');
    expect(w.emitted('update:tab')?.[1]).toEqual(['tree']);
    await items[2].trigger('click');
    expect(w.emitted('update:tab')?.[2]).toEqual(['files']);
  });

  it('目录页签渲染文件树（无项目时显示空态，不请求）', async () => {
    const w = mount({ tab: 'tree', projectId: null });
    await w.vm.$nextTick();
    expect(w.find('.ftv').exists()).toBe(true);
    expect(w.find('.filterbtn').exists()).toBe(false);
    expect(w.find('.searchinput').exists()).toBe(false);
  });

  it('消息页签：空态、打开/删除（无清空按钮）', async () => {
    const w = mount({ tab: 'messages' });
    expect(w.find('.empty').text()).toBeTruthy();

    const messages = [{ text: 'hello', ts: new Date(2026, 8, 10, 12, 0, 0).getTime(), tabName: 'tab1' }];
    const w2 = mount({ tab: 'messages', messages });
    await w2.vm.$nextTick();
    expect(w2.findAll('.mrow')).toHaveLength(1);
    expect(w2.find('.mtab').text()).toBe('tab1');
    expect(w2.find('.clear').exists()).toBe(false);
    await w2.find('.mrow').trigger('click');
    expect(w2.emitted('open-message')?.[0]).toEqual(['hello']);
    await w2.find('.mrow .x').trigger('click');
    expect(w2.emitted('remove-message')?.[0]).toEqual([messages[0]]);
  });

  it('超过一页时显示 more，滚动到底部加载下一页', async () => {
    const items = Array.from({ length: 60 }, (_, i) => entry({ name: `f${i}.ts`, path: `f${i}.ts`, ts: 1000 + i }));
    const w = mount({ items });
    await w.vm.$nextTick();
    expect(w.findAll('.row')).toHaveLength(50);
    expect(w.find('.more').exists()).toBe(true);

    const list = w.find('.list').element as HTMLElement;
    Object.defineProperty(list, 'scrollTop', { value: 100, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(list, 'scrollHeight', { value: 120, configurable: true });
    await w.find('.list').trigger('scroll');
    await w.vm.$nextTick();
    expect(w.findAll('.row')).toHaveLength(60);
    expect(w.find('.foot').exists()).toBe(true);
  });

  it('消息页筛选：仅当前会话 / 全部会话 两个互斥按钮；文件页不渲染', async () => {
    const w = mount({ tab: 'messages' });
    const btns = w.findAll('.filterbtn');
    expect(btns).toHaveLength(2);
    expect(btns[0].text()).toBe(t('hist.filter.on'));
    expect(btns[1].text()).toBe(t('hist.filter.off'));
    expect(btns[0].classes()).toContain('on');
    expect(btns[1].classes()).not.toContain('on');
    await btns[1].trigger('click');
    expect(w.emitted('update:filter')?.[0]).toEqual([false]);
    await btns[0].trigger('click');
    expect(w.emitted('update:filter')?.[1]).toEqual([true]);

    const off = mount({ tab: 'messages', filter: false });
    const offBtns = off.findAll('.filterbtn');
    expect(offBtns[0].classes()).not.toContain('on');
    expect(offBtns[1].classes()).toContain('on');

    const files = mount({ tab: 'files' });
    expect(files.find('.filterbtn').exists()).toBe(false);
  });

  it('全部会话：渲染会话树，默认收起只显示标题，点行展开', async () => {
    const messages = [
      { text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' },
      { text: 'm2', ts: 200, sessionId: 's2', tabName: 'B' },
    ];
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages, liveSessionIds: ['s2'] });
    await w.vm.$nextTick();
    const nodes = w.findAll('.tnode');
    expect(nodes).toHaveLength(2);
    expect(nodes.map((n) => n.find('.tname').text())).toEqual(['B', 'A']);
    expect(nodes[0].find('.live-dot').classes()).toContain('on');  // s2 运行中：绿色呼吸灯
    expect(nodes[1].find('.live-dot').exists()).toBe(true);        // 未运行：灰色圆点
    expect(nodes[1].find('.live-dot').classes()).not.toContain('on');
    expect(w.findAll('.mrow')).toHaveLength(0);              // 默认收起，只显示标题
    await nodes[1].trigger('click');                          // 展开 A
    expect(w.findAll('.mrow')).toHaveLength(1);
    await nodes[1].find('.topen').trigger('click');
    expect(w.emitted('open-session')?.[0]).toEqual(['s1', 'A']);
    await nodes[1].find('.tedit').trigger('click');
    expect(w.emitted('edit-session')?.[0]).toEqual(['s1', 'A']);
  });

  it('全部会话（分会话）：当前工作目录的会话置顶并用分隔线隔开', async () => {
    const messages = [
      { text: 'other', ts: 300, sessionId: 's2', tabName: 'Other' },
      { text: 'cur', ts: 100, sessionId: 's1', tabName: 'Cur' },
    ];
    const w = mount({
      tab: 'messages', filter: false, allStyle: 'tree', messages,
      sessions: [
        { id: 's1', name: 'Cur', cwd: 'D:/work/cur' },
        { id: 's2', name: 'Other', cwd: 'D:/work/other' },
      ],
      projectRoot: 'D:\\work\\cur',
    });
    await w.vm.$nextTick();
    const names = w.findAll('.tname').map((n) => n.text());
    expect(names).toEqual(['Cur', 'Other']);              // 当前目录在前（尽管更旧）
    expect(w.find('.dirsep').exists()).toBe(true);
    expect(w.find('.dirsep').text()).toBe(t('hist.tree.other_dirs'));
  });

  it('全部会话（分会话）：同一目录或无当前目录时不显示分隔线', async () => {
    const messages = [{ text: 'x', ts: 1, sessionId: 's1', tabName: 'A' }];
    const same = mount({
      tab: 'messages', filter: false, allStyle: 'tree', messages,
      sessions: [{ id: 's1', name: 'A', cwd: '/work/a' }], projectRoot: '/work/a',
    });
    await same.vm.$nextTick();
    expect(same.find('.dirsep').exists()).toBe(false);
    const none = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await none.vm.$nextTick();
    expect(none.find('.dirsep').exists()).toBe(false);
  });

  it('全部会话：账本/运行中的空会话也展示且可打开', async () => {
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages: [], sessions: [{ id: 's9', name: '空会话' }] });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(1);
    expect(w.find('.tname').text()).toBe('空会话');
    expect(w.find('.tcount').exists()).toBe(false);
    await w.find('.topen').trigger('click');
    expect(w.emitted('open-session')?.[0]).toEqual(['s9', '空会话']);
  });

  it('全部会话：无 sessionId 的组禁用打开', async () => {
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages: [{ text: 'x', ts: 1, tabName: 'only' }] });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(1);
    expect(w.find('.topen').exists()).toBe(false);
    expect(w.find('.tedit').exists()).toBe(false);
  });

  it('全部会话：自定义页签名覆盖节点标签（含账本空会话）', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: '旧名' }];
    const w = mount({
      tab: 'messages', filter: false, allStyle: 'tree', messages,
      sessions: [{ id: 's1', name: '服务端旧名' }, { id: 's2', name: '服务端B' }],
      sessionNames: { s1: '自定义A', s2: '自定义B' },
    });
    await w.vm.$nextTick();
    const names = w.findAll('.tname').map((n) => n.text());
    expect(names).toEqual(['自定义A', '自定义B']);
  });

  it('全部会话：agent 会话节点名日期放末尾，shell 不变', async () => {
    const created = new Date(2026, 10, 28, 9, 0, 0).getTime();
    const w = mount({
      tab: 'messages', filter: false, allStyle: 'tree', messages: [],
      sessions: [
        { id: 'sa', name: 'AgentA', kind: 'agent', createdAt: created, updatedAt: created },
        { id: 'sb', name: '20261128_带日期', kind: 'agent', createdAt: created, updatedAt: created },
        { id: 'sc', name: '带日期2_20261128', kind: 'agent', createdAt: created, updatedAt: created },
        { id: 'ss', name: 'ShellB', kind: 'shell', createdAt: created, updatedAt: created },
      ],
    });
    await w.vm.$nextTick();
    const names = w.findAll('.tname').map((n) => n.text());
    expect(names).toContain('AgentA 2026-11-28');
    expect(names).toContain('带日期 2026-11-28');
    expect(names).toContain('带日期2 2026-11-28');
    expect(names).toContain('ShellB');
    expect(names).not.toContain('2026-11-28 AgentA');
    expect(names).not.toContain('20261128_带日期');
    expect(names).not.toContain('2026-11-28 ShellB');
  });

  it('全部会话：会话名下方展示工作路径，末尾文件夹名始终可见', async () => {
    const created = new Date(2026, 10, 28, 9, 0, 0).getTime();
    const cwd = 'D:\\work\\repo\\alpha';
    const w = mount({
      tab: 'messages', filter: false, allStyle: 'tree', messages: [],
      sessions: [{ id: 'sa', name: 'AgentA', kind: 'agent', createdAt: created, updatedAt: created, cwd }],
    });
    await w.vm.$nextTick();
    const cwdEl = w.find('.tcwd');
    expect(cwdEl.exists()).toBe(true);
    expect(cwdEl.attributes('title')).toBe(cwd);
    expect(w.find('.tcwd-last').text()).toBe('alpha');
    expect(cwdEl.text()).toContain('D:\\work\\repo\\');
  });

  it('全部会话（平铺）：消息下方也展示所属会话目录', async () => {
    const cwd = 'D:\\work\\repo\\beta';
    const w = mount({
      tab: 'messages', filter: false,
      messages: [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }],
      sessions: [{ id: 's1', name: 'A', cwd }],
    });
    await w.vm.$nextTick();
    const cwdEl = w.find('.mcwd');
    expect(cwdEl.exists()).toBe(true);
    expect(cwdEl.attributes('title')).toBe(cwd);
    expect(w.find('.mcwd .tcwd-last').text()).toBe('beta');
  });

  it('工作目录不存在时加中划线标识', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }];
    const missing = { id: 's1', name: 'A', cwd: 'D:\\work\\gone', cwdExists: false };
    const tree = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages, sessions: [missing] });
    await tree.vm.$nextTick();
    expect(tree.find('.tcwd').classes()).toContain('cwd-missing');

    const flat = mount({ tab: 'messages', filter: false, messages, sessions: [missing] });
    await flat.vm.$nextTick();
    expect(flat.find('.mcwd').classes()).toContain('cwd-missing');

    const fine = mount({ tab: 'messages', filter: false, messages, sessions: [{ ...missing, cwdExists: true }] });
    await fine.vm.$nextTick();
    expect(fine.find('.mcwd').classes()).not.toContain('cwd-missing');
  });

  it('仅当前会话（平铺）：消息下方也展示目录', async () => {
    const cwd = 'D:\\work\\repo\\gamma';
    const w = mount({
      tab: 'messages', filter: true,
      messages: [{ text: 'x', ts: 1, sessionId: 's2', tabName: 't' }],
      sessions: [{ id: 's2', name: 't', cwd }],
    });
    await w.vm.$nextTick();
    expect(w.find('.mcwd').exists()).toBe(true);
    expect(w.find('.mcwd .tcwd-last').text()).toBe('gamma');
  });

  it('仅当前会话：仍是平铺消息', async () => {
    const w = mount({ tab: 'messages', filter: true, messages: [{ text: 'x', ts: 1, tabName: 't' }] });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(0);
    expect(w.findAll('.mrow')).toHaveLength(1);
  });

  it('全部会话：默认平铺，不渲染会话树', async () => {
    const messages = [
      { text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' },
      { text: 'm2', ts: 200, sessionId: 's2', tabName: 'B' },
    ];
    const w = mount({ tab: 'messages', filter: false, messages });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(0);
    expect(w.findAll('.mrow')).toHaveLength(2);
    expect(w.findAll('.mtab').map((x) => x.text())).toEqual(['A', 'B']);
  });

  it('全部会话（平铺）：会话标题旁展示活跃绿色呼吸灯与不活跃灰色圆点', async () => {
    const messages = [
      { text: 'live msg', ts: 200, sessionId: 's1', tabName: '运行会话' },
      { text: 'idle msg', ts: 100, sessionId: 's2', tabName: '空闲会话' },
    ];
    const w = mount({ tab: 'messages', filter: false, messages, liveSessionIds: ['s1'] });
    await w.vm.$nextTick();
    const rows = w.findAll('.mrow');
    expect(rows[0].find('.live-dot').classes()).toContain('on');
    expect(rows[1].find('.live-dot').exists()).toBe(true);
    expect(rows[1].find('.live-dot').classes()).not.toContain('on');
  });

  it('全部会话：平铺会话名开头的日期挪到末尾', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: '20261128_修bug' }];
    const w = mount({ tab: 'messages', filter: false, messages });
    await w.vm.$nextTick();
    expect(w.find('.mtab').text()).toBe('修bug_20261128');
  });

  it('全部会话：平铺点会话名 emit open-session 恢复会话，不触发 open-message', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }];
    const w = mount({ tab: 'messages', filter: false, messages });
    await w.vm.$nextTick();
    const badge = w.find('.mtab');
    expect(badge.classes()).toContain('clickable');
    await badge.trigger('click');
    expect(w.emitted('open-session')?.[0]).toEqual(['s1', 'A']);
    expect(w.emitted('open-message')).toBeUndefined();
  });

  it('全部会话：点消息行 emit open-message 并带上所属会话', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }];
    const w = mount({ tab: 'messages', filter: false, messages });
    await w.vm.$nextTick();
    await w.find('.mrow').trigger('click');
    expect(w.emitted('open-message')?.[0]).toEqual(['m1', 's1', 'A']);
  });

  it('会话树消息行 emit open-message 时带所属会话', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }];
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await w.vm.$nextTick();
    await w.find('.tnode').trigger('click');                  // 默认收起，先展开
    await w.find('.mrow').trigger('click');
    expect(w.emitted('open-message')?.[0]).toEqual(['m1', 's1', 'A']);
  });

  it('全部会话：无 sessionId 的会话名不可点', async () => {
    const messages = [{ text: 'm1', ts: 100, tabName: 'only' }];
    const w = mount({ tab: 'messages', filter: false, messages });
    await w.vm.$nextTick();
    const badge = w.find('.mtab');
    expect(badge.classes()).not.toContain('clickable');
    await badge.trigger('click');
    expect(w.emitted('open-session')).toBeUndefined();
  });

  it('全部会话：显式 allStyle=tree 时渲染会话树', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }];
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(1);
    expect(w.findAll('.mrow')).toHaveLength(0);              // 默认收起
  });

  it('全部会话：列出全部历史会话，搜索能命中超过默认节点上限的旧会话', async () => {
    const messages = Array.from({ length: 40 }, (_, i) => ({
      text: `m${i}`, ts: i + 1, sessionId: `s${i}`, tabName: `会话${i}`,
    }));
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(40);
    await w.find('.searchinput').setValue('会话0');
    expect(w.findAll('.tnode')).toHaveLength(1);
    expect(w.find('.tname').text()).toBe('会话0');
  });

  it('全部会话树视图按会话数分页，不因单个会话消息多而少显示会话', async () => {
    const messages = Array.from({ length: 5 }).flatMap((_, s) =>
      Array.from({ length: 20 }, (_, i) => ({ text: `m${s}-${i}`, ts: s * 100 + i, sessionId: `s${s}`, tabName: `会话${s}` })));
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(5);
  });

  it('全部会话树视图按 50 分页，点「更多」后展示全部会话', async () => {
    const messages = Array.from({ length: 60 }, (_, i) => ({
      text: `m${i}`, ts: i + 1, sessionId: `s${i}`, tabName: `会话${i}`,
    }));
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(50);
    expect(w.find('.more').exists()).toBe(true);
    await w.find('.more').trigger('click');
    await w.vm.$nextTick();
    expect(w.findAll('.tnode')).toHaveLength(60);
    expect(w.find('.more').exists()).toBe(false);
  });

  it('全部会话：不同 session 的页签名带不同背景色类', async () => {
    const messages = [
      { text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' },
      { text: 'm2', ts: 200, sessionId: 's2', tabName: 'B' },
    ];
    const flat = mount({ tab: 'messages', filter: false, messages });
    await flat.vm.$nextTick();
    const cls = flat.findAll('.mtab').map((x) => x.classes().find((c) => c.startsWith('sc-')));
    expect(cls[0]).toBeTruthy();
    expect(cls[1]).toBeTruthy();
    expect(cls[0]).not.toBe(cls[1]);   // 不同会话 → 不同色

    const tree = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await tree.vm.$nextTick();
    const nodeCls = tree.findAll('.tname').map((x) => x.classes().find((c) => c.startsWith('sc-')));
    expect(nodeCls[0]).toBeTruthy();
    expect(nodeCls[0]).not.toBe(nodeCls[1]);
  });

  it('样式子切换仅在全部会话出现，点击 emit update:all-style', async () => {
    const cur = mount({ tab: 'messages', filter: true });
    expect(cur.find('.stylebtn').exists()).toBe(false);

    const off = mount({ tab: 'messages', filter: false });
    const btns = off.findAll('.stylebtn');
    expect(btns).toHaveLength(2);
    expect(btns[0].text()).toBe(t('hist.style.flat'));
    expect(btns[1].text()).toBe(t('hist.style.tree'));
    expect(btns[0].classes()).toContain('on');
    expect(btns[1].classes()).not.toContain('on');
    await btns[1].trigger('click');
    expect(off.emitted('update:all-style')?.[0]).toEqual(['tree']);
    await btns[0].trigger('click');
    expect(off.emitted('update:all-style')?.[1]).toEqual(['flat']);

    const files = mount({ tab: 'files' });
    expect(files.find('.stylebtn').exists()).toBe(false);
  });

  it('消息行渲染收藏控件，点 + 不触发 open-message', async () => {
    const messages = [{ text: 'collect me', ts: 1, tabName: 't' }];
    const w = mount({ tab: 'messages', messages });
    await w.vm.$nextTick();
    const add = w.find('.mrow .pcadd');
    expect(add.exists()).toBe(true);
    await add.trigger('click');
    expect(w.emitted('open-message')).toBeUndefined();
  });

  it('会话树消息行也渲染收藏控件', async () => {
    const messages = [{ text: 'm1', ts: 100, sessionId: 's1', tabName: 'A' }];
    const w = mount({ tab: 'messages', filter: false, allStyle: 'tree', messages });
    await w.vm.$nextTick();
    await w.find('.tnode').trigger('click');                  // 默认收起，先展开
    expect(w.find('.mrow .pcadd').exists()).toBe(true);
  });
});
