import { LLM_PROVIDER_PRESETS, isVisionModel, type LlmProviderPreset } from '@devflow/shared/llm-presets';
import { apiKeysOf, type OpencodeConfigJson } from './opencodeConfig';
import type { ProviderSelection } from './useLlm';

export interface ConfiguredProvider {
  id: string;
  name: string;
  baseURL: string;
  custom: boolean;
  hasKey: boolean;
  apiKey: string;
  keyOriginal?: string;
  models: string[];
  extraModels: string;
  modelVision?: Record<string, boolean>;
}

export function providersFromConfig(
  config: OpencodeConfigJson | null,
  presets: LlmProviderPreset[] = LLM_PROVIDER_PRESETS,
): ConfiguredProvider[] {
  const prov = config?.provider || {};
  const presetMap = new Map(presets.map((p) => [p.id, p]));
  return Object.entries(prov).map(([id, p]) => {
    const preset = presetMap.get(id);
    const options = p?.options || {};
    const ids = Object.keys(p?.models || {});
    const presetIds = preset ? preset.models.map((m) => m.id) : [];
    const selected = preset ? ids.filter((m) => presetIds.includes(m)) : [];
    const extra = preset ? ids.filter((m) => !presetIds.includes(m)) : ids;
    const keyText = apiKeysOf(options).join(', ');
    const modelVision: Record<string, boolean> = {};
    for (const mid of ids) {
      const entry = p?.models?.[mid];
      modelVision[mid] = entry && typeof entry.attachment === 'boolean'
        ? entry.attachment
        : isVisionModel(id, mid);
    }
    return {
      id,
      name: (typeof p?.name === 'string' && p.name) || preset?.name || id,
      baseURL: (typeof options.baseURL === 'string' && options.baseURL) || preset?.baseURL || '',
      custom: !preset,
      hasKey: !!keyText,
      apiKey: keyText,
      keyOriginal: keyText,
      models: selected,
      extraModels: extra.join(', '),
      modelVision,
    };
  });
}

export interface PresetOption { id: string; name: string; added: boolean }

// 「添加」下拉的选项：列出全部预设，已配置的标记 added（前端置灰/标注，避免误以为缺失）。
export function presetOptions(
  list: ConfiguredProvider[],
  presets: LlmProviderPreset[] = LLM_PROVIDER_PRESETS,
): PresetOption[] {
  const ids = new Set(list.map((p) => p.id));
  return presets.map((p) => ({ id: p.id, name: p.name, added: ids.has(p.id) }));
}

function splitIds(text: string): string[] {
  return text.split(',').map((t) => t.trim()).filter(Boolean);
}

export function buildProviders(list: ConfiguredProvider[]): ProviderSelection[] {
  const out: ProviderSelection[] = [];
  for (const s of list) {
    const id = s.id.trim();
    const models = [...new Set([...s.models.map((m) => m.trim()).filter(Boolean), ...splitIds(s.extraModels)])];
    const unchanged = s.apiKey === (s.keyOriginal ?? '');
    const modelVision: Record<string, boolean> = {};
    for (const m of models) {
      modelVision[m] = typeof s.modelVision?.[m] === 'boolean'
        ? s.modelVision[m]
        : isVisionModel(id, m);
    }
    out.push({ id, name: s.name.trim(), baseURL: s.baseURL.trim(), apiKey: unchanged ? '' : s.apiKey.trim(), models, modelVision });
  }
  return out;
}

export function modelOptions(list: ConfiguredProvider[]): string[] {
  const out: string[] = [];
  for (const s of list) {
    if (!s.id.trim()) continue;
    for (const m of new Set([...s.models.map((x) => x.trim()).filter(Boolean), ...splitIds(s.extraModels)])) {
      out.push(`${s.id}/${m}`);
    }
  }
  return out;
}
