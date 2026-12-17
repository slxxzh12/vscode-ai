// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { t } from '../i18n';
import HistorySearchView from './HistorySearchView.vue';

function mountSearch(props: Record<string, unknown> = {}) {
  return mountC(HistorySearchView, { props, global: { plugins: [ElementPlus] } });
}

const messages = Array.from({ length: 260 }, (_, i) => ({
  text: `历史消息 ${i}`,
  ts: Date.now() - i * 1000,
  sessionId: 's1',
  tabName: '会话一',
}));
messages.push({ text: '最后一条部署脚本', ts: Date.now() - 999000, sessionId: 's2', tabName: '部署' });

describe('HistorySearchView', () => {
  it('表格分页展示历史消息，默认每页 100 条', () => {
    const w = mountSearch({ messages });
    expect(w.findAll('.el-table__row')).toHaveLength(100);
    expect(w.find('.hs-summary').text()).toContain(t('msgsearch.summary_all', { total: messages.length }));
    expect(w.find('.hs-table').exists()).toBe(true);
    expect(w.find('.hs-pager').exists()).toBe(true);
  });

  it('翻页后展示下一页数据', async () => {
    const w = mountSearch({ messages });
    const pager = w.findAll('.el-pager li.number');
    expect(pager.length).toBeGreaterThan(1);
    await pager[1].trigger('click');
    const rows = w.findAll('.el-table__row');
    expect(rows).toHaveLength(100);
    expect(rows[0].text()).toContain('历史消息 100');
  });

  it('按时间倒序展示消息（最新在前）', async () => {
    const w = mountSearch({
      messages: [
        { text: '最旧', ts: 1000, sessionId: 's1', tabName: '会话' },
        { text: '最新', ts: 3000, sessionId: 's1', tabName: '会话' },
        { text: '中间', ts: 2000, sessionId: 's1', tabName: '会话' },
      ],
    });
    await flushPromises();
    await w.vm.$nextTick();
    const rows = w.findAll('.el-table__row');
    expect(rows.map((r) => r.text())).toEqual([
      expect.stringContaining('最新'),
      expect.stringContaining('中间'),
      expect.stringContaining('最旧'),
    ]);
  });

  it('搜索框对全部历史消息过滤并高亮', async () => {
    const w = mountSearch({ messages });
    const input = w.find('input');
    await input.setValue('部署');
    const rows = w.findAll('.el-table__row');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('最后一条部署脚本');
    expect(rows[0].find('.hlm').text()).toBe('部署');
  });

  it('目录列完整展示会话路径，不省略', async () => {
    const cwd = 'D:\\work\\very\\long\\repo\\alpha\\sub';
    const w = mountSearch({
      messages: [{ text: 'a', ts: Date.now(), sessionId: 's1', tabName: '会话' }],
      sessions: [{ id: 's1', name: '会话', cwd }],
    });
    await flushPromises();
    await w.vm.$nextTick();
    expect(w.find('.hs-cwd').text()).toBe(cwd);
  });

  it('点击表格行 emit open-message 并携带会话信息', async () => {
    const w = mountSearch({ messages: [messages[0]] });
    await w.find('.el-table__row').trigger('click');
    expect(w.emitted('open-message')?.[0]).toEqual([messages[0].text, 's1', '会话一']);
  });

  it('会话列展示活跃绿色呼吸灯与不活跃灰色圆点', async () => {
    const w = mountSearch({
      messages: [
        { text: 'a', ts: Date.now(), sessionId: 's1', tabName: '活跃会话' },
        { text: 'b', ts: Date.now() - 1000, sessionId: 's2', tabName: '空闲会话' },
      ],
      liveSessionIds: ['s1'],
    });
    await flushPromises();
    await w.vm.$nextTick();
    const dots = w.findAll('.hs-dot');
    expect(dots).toHaveLength(2);
    expect(dots[0].classes()).toContain('on');
    expect(dots[1].classes()).not.toContain('on');
  });

  it('返回按钮 emit close', async () => {
    const w = mountSearch({ messages: [] });
    await w.find('.hs-back').trigger('click');
    expect(w.emitted('close')).toHaveLength(1);
  });
});
