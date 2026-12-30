import { LLM_PROVIDER_PRESETS, isVisionModel, type LlmProviderPreset } from '@devflow/shared/llm-presets';
import { apiKeysOf, type OpencodeConfigJson } from './opencodeConfig';
import type { ProviderSelection } from './useLlm';

export interface ConfiguredProvider {
  id: string;
  name: string;
  baseURL: string;
  custom: boolean;
  jsProxy?: boolean;
  hasKey: boolean;
  apiKey: string;
  keyOriginal?: string;
  models: string[];
  extraModels: string;
  modelVision?: Record<string, boolean>;
}

function entryVision(entry: Record<string, any> | undefined, providerId: string, modelId: string): boolean {
  if (entry && typeof entry.attachment === 'boolean') return entry.attachment;
  const input = entry && entry.modalities && Array.isArray(entry.modalities.input)
    ? entry.modalities.input.map(String)
    : [];
  if (input.length) return input.includes('image');
  return isVisionModel(providerId, modelId);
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
    const jsProxy = options.jsProxy === true;
    const ids = Object.keys(p?.models || {});
    const presetIds = preset ? preset.models.map((m) => m.id) : [];
    const selected = preset ? ids.filter((m) => presetIds.includes(m)) : [];
    const extra = preset ? ids.filter((m) => !presetIds.includes(m)) : ids;
    const keyText = apiKeysOf(options).join(', ');
    const modelVision: Record<string, boolean> = {};
    for (const mid of ids) {
      modelVision[mid] = entryVision(p?.models?.[mid], id, mid);
    }
    return {
      id,
      name: (typeof p?.name === 'string' && p.name) || preset?.name || id,
      baseURL: jsProxy ? '' : ((typeof options.baseURL === 'string' && options.baseURL) || preset?.baseURL || ''),
      custom: !preset,
      jsProxy,
      hasKey: jsProxy ? false : !!keyText,
      apiKey: jsProxy ? '' : keyText,
      keyOriginal: jsProxy ? '' : keyText,
      models: jsProxy ? [] : selected,
      extraModels: jsProxy ? '' : extra.join(', '),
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
    const jsProxy = s.jsProxy === true;
    out.push({
      id,
      name: s.name.trim(),
      baseURL: jsProxy ? '' : s.baseURL.trim(),
      apiKey: jsProxy || unchanged ? '' : s.apiKey.trim(),
      models,
      modelVision,
      ...(jsProxy ? { jsProxy: true } : {}),
    });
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
