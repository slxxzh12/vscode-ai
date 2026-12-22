// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import CsvTable from './CsvTable.vue';

describe('CsvTable', () => {
  it('renders CSV as an Element Plus table', async () => {
    const w = mountC(CsvTable, {
      props: { text: 'name,age\nAlice,30\nBob,25' },
      global: { plugins: [ElementPlus] },
    });
    await flushPromises();
    const rows = w.findAll('.el-table__row');
    expect(rows.length).toBe(2);
    expect(w.text()).toContain('name');
    expect(rows[0].text()).toContain('Alice');
    expect(rows[0].text()).toContain('30');
  });

  it('大数据量 CSV 初始展示 200 行，滚动到底部继续加载剩余数据', async () => {
    const lines = ['id,value'];
    for (let i = 0; i < 450; i += 1) lines.push(`${i},v${i}`);
    const w = mountC(CsvTable, {
      props: { text: lines.join('\n') },
      global: { plugins: [ElementPlus] },
    });
    await flushPromises();
    expect(w.findAll('.el-table__row').length).toBe(200);
    expect(w.find('.csv-more').exists()).toBe(true);
    const wrap = w.find('.el-scrollbar__wrap').element as HTMLElement;
    expect(wrap).toBeTruthy();
    Object.defineProperty(wrap, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(wrap, 'clientHeight', { value: 300, configurable: true });
    wrap.scrollTop = 1700;
    wrap.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(w.findAll('.el-table__row').length).toBe(400);
    Object.defineProperty(wrap, 'scrollHeight', { value: 4000, configurable: true });
    wrap.scrollTop = 3700;
    wrap.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(w.findAll('.el-table__row').length).toBe(450);
    expect(w.find('.csv-more').exists()).toBe(false);
    w.unmount();
  });

  it('点击表头排序：支持升序/降序/取消，且筛选入口不触发布局排序', async () => {
    const w = mountC(CsvTable, {
      props: { text: 'name,age\nBob,25\nAlice,30\nCara,20' },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    const firstRowText = () => w.findAll('.el-table__row')[0]?.text() || '';
    expect(firstRowText()).toContain('Bob');
    const th = w.findAll('.el-table__header th')[0];
    await th.trigger('click');
    await flushPromises();
    expect(firstRowText()).toContain('Alice');
    await th.trigger('click');
    await flushPromises();
    expect(firstRowText()).toContain('Cara');
    await th.trigger('click');
    await flushPromises();
    expect(firstRowText()).toContain('Bob');
    expect(w.find('.csv-th-filter').exists()).toBe(true);
    w.unmount();
  });

  it('大 CSV 支持通过表头筛选数据，筛选后只展示命中行并重置滚动加载窗口', async () => {
    const lines = ['id,value'];
    for (let i = 0; i < 450; i += 1) lines.push(`${i},${i === 42 ? 'target-row-xyz' : `v${i}`}`);
    const w = mountC(CsvTable, {
      props: { text: lines.join('\n') },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    const filters = w.findAll('.csv-th-filter');
    expect(filters.length).toBeGreaterThanOrEqual(2);
    await filters[1].trigger('click');
    await flushPromises();
    const inputs = w.findAll('.csv-fpop input');
    const input = inputs[inputs.length - 1];
    expect(input?.exists()).toBe(true);
    await input.setValue('target-row-xyz');
    await flushPromises();
    expect(w.findAll('.el-table__row').length).toBe(1);
    expect(w.find('.el-table__row').text()).toContain('42');
    expect(w.find('.csv-more').exists()).toBe(false);
    await input.setValue('');
    await flushPromises();
    expect(w.findAll('.el-table__row').length).toBe(200);
    w.unmount();
  });
});
