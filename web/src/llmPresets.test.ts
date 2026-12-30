import { describe, it, expect } from 'vitest';
import { providersFromConfig, presetOptions, buildProviders, modelOptions, type ConfiguredProvider } from './llmPresets';

describe('llmPresets helpers', () => {
  it('providersFromConfig 回显预设与自定义 provider', () => {
    const list = providersFromConfig({
      provider: {
        deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-flash': {}, 'my-extra': {} } },
        corp: { name: 'Corp', options: { baseURL: 'https://gw/v1', apiKey: 'C' }, models: { a: {}, b: {} } },
      },
    });
    const ds = list.find((s) => s.id === 'deepseek')!;
    expect(ds.custom).toBe(false);
    expect(ds.name).toBe('DeepSeek');
    expect(ds.baseURL).toBe('https://api.deepseek.com/v1');
    expect(ds.hasKey).toBe(true);
    expect(ds.apiKey).toBe('K');
    expect(ds.keyOriginal).toBe('K');
    expect(ds.models).toEqual(['deepseek-flash']);
    expect(ds.extraModels).toBe('my-extra');
    expect(ds.modelVision).toEqual({ 'deepseek-flash': true, 'my-extra': false });

    const corp = list.find((s) => s.id === 'corp')!;
    expect(corp.custom).toBe(true);
    expect(corp.name).toBe('Corp');
    expect(corp.baseURL).toBe('https://gw/v1');
    expect(corp.apiKey).toBe('C');
    expect(corp.models).toEqual([]);
    expect(corp.extraModels).toBe('a, b');
  });

  it('providersFromConfig 回显多个 key（apiKeys 数组）', () => {
    const list = providersFromConfig({ provider: { rot: { options: { baseURL: 'https://gw/v1', apiKeys: ['A', 'B'] } } } });
    expect(list[0].apiKey).toBe('A, B');
    expect(list[0].hasKey).toBe(true);
  });

  it('providersFromConfig 空配置返回空数组（不再平铺预设）', () => {
    expect(providersFromConfig({ provider: {} })).toEqual([]);
    expect(providersFromConfig(null)).toEqual([]);
  });

  it('presetOptions 列出全部预设并标注已配置项', () => {
    const list = providersFromConfig({ provider: { deepseek: {} } });
    const opts = presetOptions(list);
    expect(opts.map((o) => o.id)).toEqual(['deepseek', 'glm', 'qwen', 'minimax']);
    expect(opts.find((o) => o.id === 'deepseek')!.added).toBe(true);
    expect(opts.find((o) => o.id === 'glm')!.added).toBe(false);
  });

  it('buildProviders 合并勾选与手填、去重去空', () => {
    const list: ConfiguredProvider[] = [
      { id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', custom: false, hasKey: false, apiKey: 'NEW', models: ['deepseek-v4-flash'], extraModels: 'my-extra, , deepseek-v4-flash' },
    ];
    expect(buildProviders(list)).toEqual([
      {
        id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', apiKey: 'NEW',
        models: ['deepseek-v4-flash', 'my-extra'],
        modelVision: { 'deepseek-v4-flash': false, 'my-extra': false },
      },
    ]);
  });

  it('providersFromConfig 回显 attachment，并对缺失项按已知模型识别默认值', () => {
    const list = providersFromConfig({
      provider: {
        deepseek: {
          options: { apiKey: 'K' },
          models: {
            'deepseek-v4-flash-vision-exp': { attachment: false },
            'glm-4.6': {},
          },
        },
        custom: { options: { baseURL: 'https://x/v1', apiKey: 'C' }, models: { 'my-vl': { attachment: true } } },
      },
    });
    expect(list.find((s) => s.id === 'deepseek')!.modelVision).toEqual({
      'deepseek-v4-flash-vision-exp': false,
      'glm-4.6': false,
    });
    expect(list.find((s) => s.id === 'custom')!.modelVision).toEqual({ 'my-vl': true });
  });

  it('JS 代理 provider 回显并提交 modelVision', () => {
    const list = providersFromConfig({
      provider: {
        'js-proxy': {
          options: { jsProxy: true },
          models: {
            m1: { attachment: true, modalities: { input: ['text', 'image'], output: ['text'] } },
            m2: {},
          },
        },
      },
    });
    const p = list.find((s) => s.id === 'js-proxy')!;
    expect(p.jsProxy).toBe(true);
    expect(p.modelVision).toEqual({ m1: true, m2: false });
    expect(buildProviders([{ ...p, extraModels: 'm1, m2' }])[0].modelVision).toEqual({ m1: true, m2: false });
  });

  it('buildProviders 携带用户勾选的图像支持（含对已知模型的覆盖）', () => {
    const list: ConfiguredProvider[] = [
      {
        id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', custom: false, hasKey: false, apiKey: 'NEW',
        models: ['deepseek-v4-flash-vision-exp'], extraModels: '', modelVision: { 'deepseek-v4-flash-vision-exp': false },
      },
    ];
    expect(buildProviders(list)[0].modelVision).toEqual({ 'deepseek-v4-flash-vision-exp': false });
  });

  it('buildProviders 未改动 key 时不回传（交由服务端保留原 key）', () => {
    const list: ConfiguredProvider[] = [
      { id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', custom: false, hasKey: true, apiKey: 'K', keyOriginal: 'K', models: ['deepseek-v4-flash'], extraModels: '' },
    ];
    expect(buildProviders(list)[0].apiKey).toBe('');
  });

  it('buildProviders 改动 key 时回传新值', () => {
    const list: ConfiguredProvider[] = [
      { id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', custom: false, hasKey: true, apiKey: 'K2', keyOriginal: 'K', models: ['deepseek-v4-flash'], extraModels: '' },
    ];
    expect(buildProviders(list)[0].apiKey).toBe('K2');
  });

  it('modelOptions 汇总 provider/model', () => {
    const list: ConfiguredProvider[] = [
      { id: 'deepseek', name: 'DeepSeek', baseURL: '', custom: false, hasKey: false, apiKey: '', models: ['deepseek-v4-flash'], extraModels: '' },
      { id: 'corp', name: 'Corp', baseURL: '', custom: true, hasKey: false, apiKey: '', models: [], extraModels: 'glm-4.6' },
    ];
    expect(modelOptions(list)).toEqual(['deepseek/deepseek-v4-flash', 'corp/glm-4.6']);
  });
});
