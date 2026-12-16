// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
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
  it('表格分页展示历史消息，默认每页 50 条', () => {
    const w = mountSearch({ messages });
    expect(w.findAll('.el-table__row')).toHaveLength(50);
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
    expect(rows).toHaveLength(50);
    expect(rows[0].text()).toContain('历史消息 50');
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

  it('点击表格行 emit open-message 并携带会话信息', async () => {
    const w = mountSearch({ messages: [messages[0]] });
    await w.find('.el-table__row').trigger('click');
    expect(w.emitted('open-message')?.[0]).toEqual([messages[0].text, 's1', '会话一']);
  });

  it('返回按钮 emit close', async () => {
    const w = mountSearch({ messages: [] });
    await w.find('.hs-back').trigger('click');
    expect(w.emitted('close')).toHaveLength(1);
  });
});
