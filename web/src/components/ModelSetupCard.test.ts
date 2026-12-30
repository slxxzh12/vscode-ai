// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import { locale } from '../i18n';
import ModelSetupCard from './ModelSetupCard.vue';

function mount(opts: any = {}) { return mountC(ModelSetupCard, opts); }

async function openAdd(w: any) {
  await w.find('[data-test="add-provider"]').trigger('click');
  await flushPromises();
}
function optionOf(w: any, value: string) {
  return w.findAllComponents({ name: 'ElOption' }).find((o: any) => o.props('value') === value);
}
async function chooseAdd(w: any, value: string) {
  await openAdd(w);
  const sel = w.findComponent({ name: 'ElSelect' });
  sel.vm.$emit('update:modelValue', value);
  await flushPromises();
  await w.find('[data-test="add-confirm"]').trigger('click');
  await flushPromises();
}

function cfg(provider: Record<string, unknown>, model?: string) {
  return { path: 'x', exists: true, format: 'json', raw: '', config: model ? { provider, model } : { provider } };
}

beforeEach(() => { locale.value = 'zh-CN'; });
afterEach(() => { vi.unstubAllGlobals(); locale.value = 'zh-CN'; });

describe('ModelSetupCard', () => {
  it('回显已配置 provider（含自定义）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({
      deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-v4-flash': {} } },
      corp: { name: 'Corp', options: { baseURL: 'https://gw/v1', apiKey: 'C' }, models: { a: {} } },
    }) })));
    const w = mount();
    await flushPromises();
    expect(w.findAll('.prov')).toHaveLength(2);
    expect(w.text()).toContain('deepseek');
    const ds = w.findAll('.prov')[0];
    const keyInput = ds.find('input').element as HTMLInputElement;
    expect(keyInput.value).toBe('K');
    expect(keyInput.type).toBe('password');
    const custom = w.findAll('.prov')[1];
    expect((custom.find('input').element as HTMLInputElement).value).toBe('Corp');
    expect(custom.text()).toContain('https://gw/v1');
  });

  it('ApiKey 旁「显示明文」按钮切换 password/text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({
      deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-v4-flash': {} } },
    }) })));
    const w = mount();
    await flushPromises();
    expect((w.find('.prov input').element as HTMLInputElement).type).toBe('password');
    const reveal = w.findAll('button').find((b) => b.text() === '显示明文')!;
    expect(reveal).toBeTruthy();
    await reveal.trigger('click');
    expect((w.find('.prov input').element as HTMLInputElement).type).toBe('text');
    const hide = w.findAll('button').find((b) => b.text() === '隐藏')!;
    await hide.trigger('click');
    expect((w.find('.prov input').element as HTMLInputElement).type).toBe('password');
  });

  it('空配置时不平铺预设', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({}) })));
    const w = mount();
    await flushPromises();
    expect(w.findAll('.prov')).toHaveLength(0);
    expect(w.text()).toContain('暂无已配置的 provider');
  });

  it('添加下拉把已配置的 preset 标为已添加并禁用', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({
      deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-v4-flash': {} } },
    }) })));
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    await openAdd(w);
    const ds = optionOf(w, 'deepseek')!;
    expect(ds.props('disabled')).toBe(true);
    expect(String(ds.props('label'))).toContain('已添加');
    const glm = optionOf(w, 'glm')!;
    expect(glm.props('disabled')).toBe(false);
  });

  it('下拉添加自定义 provider 出现编辑框', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({}) })));
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    await chooseAdd(w, '__custom__');
    expect(w.findAll('.prov')).toHaveLength(1);
    expect(w.find('.prov input[placeholder="Provider ID"]').exists()).toBe(true);
    expect(w.find('.prov input[placeholder="Base URL"]').exists()).toBe(true);
  });

  it('添加 JS代理供应商：展示 JS 接口列表，保存提交 jsProxy 与自动模型', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, skipped: [] }) };
      return {
        ok: true,
        json: async () => ({
          ...cfg({ myjs: { name: 'Old JS Name', options: { jsProxy: true }, models: { m1: {} } } }),
          jsProxyName: 'JS代理',
          jsProxyEndpoints: [
            { type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1', 'm2'] },
            { type: 'image', method: 'POST', path: '/v1/images/generations', models: ['img1'] },
          ],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.text()).toContain('/v1/chat/completions');
    expect(w.text()).toContain('m1, m2');
    expect(w.text()).toContain('/v1/images/generations');
    expect(w.text()).toContain('JS代理');
    expect(w.find('.prov input[placeholder="Base URL"]').exists()).toBe(false);
    expect(w.find('.prov input[placeholder="API key"]').exists()).toBe(false);
    expect(w.find('.prov input[placeholder="名称（可选）"]').exists()).toBe(false);
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存')!;
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse(String((post[1] as RequestInit).body));
    expect(body.providers[0]).toMatchObject({ id: 'myjs', name: 'JS代理', jsProxy: true, baseURL: '', apiKey: '' });
    expect(body.providers[0].models).toEqual(['m1', 'm2', 'img1']);

    await openAdd(w);
    const jsOpt = optionOf(w, '__jsproxy__')!;
    expect(jsOpt.props('disabled')).toBe(true);
    const sel = w.findComponent({ name: 'ElSelect' });
    sel.vm.$emit('update:modelValue', '__jsproxy__');
    await flushPromises();
    await w.find('[data-test="add-confirm"]').trigger('click');
    await flushPromises();
    expect(w.findAll('.prov')).toHaveLength(1);
  });

  it('JS代理模型展示图像支持勾选并随保存提交', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, skipped: [] }) };
      return {
        ok: true,
        json: async () => ({
          ...cfg({ 'js-proxy': { name: 'JS代理', options: { jsProxy: true }, models: { m1: {}, m2: { attachment: true } } } }),
          jsProxyName: 'JS代理',
          jsProxyModels: { chat: ['m1', 'm2'] },
          jsProxyEndpoints: [{ type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1', 'm2'] }],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    const rows = w.findAll('.prov .modelrow');
    expect(rows).toHaveLength(2);
    const m1 = rows.find((r) => r.text().includes('m1'))!;
    const m2 = rows.find((r) => r.text().includes('m2'))!;
    const m1Box = m1.find('input[type="checkbox"]');
    const m2Box = m2.find('input[type="checkbox"]');
    expect((m1Box.element as HTMLInputElement).checked).toBe(false);
    expect((m2Box.element as HTMLInputElement).checked).toBe(true);
    await m1Box.setValue(true);
    await m2Box.setValue(false);
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存')!;
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse(String((post[1] as RequestInit).body));
    expect(body.providers[0].modelVision).toMatchObject({ m1: true, m2: false });
  });

  it('添加 JS代理供应商：不显示名称/Base URL/API key 输入，id 默认 js-proxy，名称来自 JS', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, skipped: [] }) };
      return {
        ok: true,
        json: async () => ({
          ...cfg({}),
          jsProxyName: 'JS代理',
          jsProxyEndpoints: [{ type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1'] }],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    await chooseAdd(w, '__jsproxy__');
    expect(w.findAll('.prov')).toHaveLength(1);
    const added = w.findAll('.prov')[0];
    expect(added.text()).toContain('JS代理');
    expect(added.text()).toContain('js-proxy');
    expect(added.find('input[placeholder="Provider ID"]').exists()).toBe(false);
    expect(added.find('input[placeholder="Base URL"]').exists()).toBe(false);
    expect(added.find('input[placeholder="API key"]').exists()).toBe(false);
    expect(added.find('input[placeholder="名称（可选）"]').exists()).toBe(false);
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存')!;
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse(String((post[1] as RequestInit).body));
    expect(body.providers[0]).toMatchObject({ id: 'js-proxy', name: 'JS代理', jsProxy: true });
  });

  it('选择 JS代理时自动直接读取最新 JS 接口与名称（无需手动重新读取）', async () => {
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      reads += 1;
      if (reads === 1) {
        return { ok: true, json: async () => ({ ...cfg({}), jsProxyName: '旧名称', jsProxyEndpoints: [] }) };
      }
      return {
        ok: true,
        json: async () => ({
          ...cfg({}),
          jsProxyName: '新JS代理',
          jsProxyEndpoints: [{ type: 'image', method: 'POST', path: '/v1/images/generations', models: ['img1'] }],
          jsProxyModels: { image: ['img1'] },
        }),
      };
    }));
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    await chooseAdd(w, '__jsproxy__');
    expect(reads).toBe(2);
    expect(w.text()).toContain('新JS代理');
    expect(w.text()).toContain('/v1/images/generations');
    expect(w.text()).toContain('img1');
  });

  it('重新加载：重载插件并保留未保存的 JS代理选择，刷新接口列表', async () => {
    let reads = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/llm-admin/plugins/reload')) {
        return { ok: true, json: async () => ({ entries: [] }) };
      }
      reads += 1;
      return {
        ok: true,
        json: async () => ({
          ...cfg({}),
          jsProxyName: 'JS代理',
          jsProxyEndpoints: [{ type: 'chat', method: 'POST', path: '/v1/chat/completions', models: [] }],
          ...(reads > 2 ? { jsProxyModels: { chat: ['m9'] } } : {}),
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    await chooseAdd(w, '__jsproxy__');
    expect(w.findAll('.prov')).toHaveLength(1);
    const reloadBtn = w.findAll('button').find((b) => b.text() === '重新读取')!;
    await reloadBtn.trigger('click');
    await flushPromises();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/llm-admin/plugins/reload') && (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true);
    expect(w.findAll('.prov')).toHaveLength(1);
    expect(w.text()).toContain('m9');
  });

  it('默认模型下拉只列出当前已配置模型', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ...cfg({
          deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-v4-flash': {} } },
          corp: { options: { baseURL: 'https://gw/v1', apiKey: 'C' }, models: {} },
        }),
        model: 'deepseek/not-configured',
      }),
    })));
    const w = mount();
    await flushPromises();
    const values = w.findAll('option').map((o) => o.attributes('value') || '');
    expect(values).toContain('deepseek/deepseek-v4-flash');
    expect(values).not.toContain('deepseek/not-configured');
  });

  it('模型按已知规则默认勾选图像支持，用户可改并随保存提交', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, skipped: [] }) };
      return {
        ok: true,
        json: async () => cfg({
          deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-flash': {} } },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await flushPromises();
    const rows = w.findAll('.modelrow');
    const flashRow = rows.find((r) => r.text().includes('deepseek-flash') && !r.text().includes('vision-exp'))!;
    const proRow = rows.find((r) => r.text().includes('deepseek-v4-pro'))!;
    const flashBoxes = flashRow.findAll('input[type="checkbox"]');
    const proBoxes = proRow.findAll('input[type="checkbox"]');
    expect((flashBoxes[0].element as HTMLInputElement).checked).toBe(true);
    expect((proBoxes[0].element as HTMLInputElement).checked).toBe(false);
    expect((flashBoxes[1].element as HTMLInputElement).checked).toBe(true);
    expect((proBoxes[1].element as HTMLInputElement).checked).toBe(false);
    await flashBoxes[1].setValue(false);
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存')!;
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse(String((post[1] as RequestInit).body));
    expect(body.providers[0].modelVision).toEqual({ 'deepseek-flash': false });
  });

  it('多个供应商模型名重复时告警并禁用保存', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({
      a: { options: { baseURL: 'https://a/v1', apiKey: 'A' }, models: { shared: {} } },
      b: { options: { baseURL: 'https://b/v1', apiKey: 'B' }, models: { shared: {} } },
    }) })));
    const w = mount();
    await flushPromises();
    expect(w.text()).toContain('模型名称不能重复');
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存')!;
    expect(saveBtn.attributes('disabled')).toBeDefined();
  });

  it('JS 代理与普通 LLM 中转供应商可共存，JS 代理只能添加一个', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => cfg({
      myjs: { name: 'My JS', options: { jsProxy: true }, models: { m1: {} } },
      deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-v4-flash': {} } },
    }) })));
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.findAll('.prov.disabled')).toHaveLength(0);
    const deepseek = w.findAll('.prov').find((p) => p.text().includes('deepseek'))!;
    expect(deepseek.find('input').attributes('disabled')).toBeUndefined();
    expect(w.findAll('option').map((o) => o.attributes('value') || '')).toContain('deepseek/deepseek-v4-flash');
    expect(w.findAll('option').map((o) => o.attributes('value') || '')).not.toContain('myjs/m1');
    await openAdd(w);
    expect(optionOf(w, '__jsproxy__')!.props('disabled')).toBe(true);
    expect(optionOf(w, 'glm')!.props('disabled')).toBe(false);
  });

  it('JS代理模型可选为默认模型并显示代理展示名；devflow-* 客户端条目可选且不报模型重复', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => {
        return {
          ...cfg({
            myjs: { name: 'JS代理', options: { jsProxy: true }, models: { m1: {} } },
            'devflow-myjs': {
              name: 'void-ai',
              options: { baseURL: 'http://127.0.0.1:22222/api/llm/myjs/v1', apiKey: 'JWT' },
              models: { m1: {} },
            },
          }, 'myjs/m1'),
          jsProxyName: 'JS代理',
          jsProxyModels: { chat: ['m1'] },
        };
      },
    })));
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    const values = w.findAll('option').map((o) => o.attributes('value') || '');
    expect(values).toContain('myjs/m1');
    expect(values).toContain('devflow-myjs/m1');
    const jsOption = w.findAll('option').find((o) => o.attributes('value') === 'myjs/m1')!;
    expect(jsOption.text()).toBe('JS代理/m1');
    expect(w.text()).not.toContain('模型名称不能重复');
    const modelSelect = w.findAll('select').find((s) => s.findAll('option').some((o) => o.attributes('value') === 'myjs/m1'))!;
    expect((modelSelect.element as HTMLSelectElement).value).toBe('myjs/m1');
  });

  it('JS代理卡片的标签显示「服务商」而不是「JS代理」', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ...cfg({ myjs: { name: 'My JS', options: { jsProxy: true }, models: {} } }),
        jsProxyName: 'My JS',
        jsProxyEndpoints: [{ type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1'] }],
      }),
    })));
    const w = mount({ global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.prov .step-tag').text()).toBe('服务商');
  });

  it('移除已配置 provider 并在保存时提交 remove', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, skipped: [] }) };
      return { ok: true, json: async () => cfg({ corp: { options: { baseURL: 'https://gw/v1', apiKey: 'C' }, models: { a: {} } } }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await flushPromises();
    const rm = w.findAll('button').find((b) => b.text() === '移除')!;
    await rm.trigger('click');
    await flushPromises();
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存')!;
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse(String((post[1] as RequestInit).body));
    expect(body.remove).toEqual(['corp']);
  });
});
