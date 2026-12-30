export const LLM_PROVIDER_PRESETS = Object.freeze([
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    models: Object.freeze([
      Object.freeze({ id: 'deepseek-flash', vision: true }),
      Object.freeze({ id: 'deepseek-v4-pro', vision: false }),
    ]),
  }),
  Object.freeze({
    id: 'glm',
    name: 'GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    models: Object.freeze([
      Object.freeze({ id: 'glm-4.6', vision: false }),
      Object.freeze({ id: 'glm-4.5-air', vision: false }),
      Object.freeze({ id: 'glm-4v-plus', vision: true }),
    ]),
  }),
  Object.freeze({
    id: 'qwen',
    name: 'Qwen',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: Object.freeze([
      Object.freeze({ id: 'qwen3-max', vision: false }),
      Object.freeze({ id: 'qwen3-coder-plus', vision: false }),
      Object.freeze({ id: 'qwen-vl-max', vision: true }),
    ]),
  }),
  Object.freeze({
    id: 'minimax',
    name: 'MiniMax',
    baseURL: 'https://api.minimax.chat/v1',
    models: Object.freeze([
      Object.freeze({ id: 'MiniMax-M2', vision: false }),
      Object.freeze({ id: 'MiniMax-Text-01', vision: false }),
      Object.freeze({ id: 'MiniMax-VL-01', vision: true }),
    ]),
  }),
]);

export function presetById(id) {
  return LLM_PROVIDER_PRESETS.find((p) => p.id === id) || null;
}

const VISION_RE = /vision|(^|[-_/])vl([-_/.]|$)|4v|omni/i;
const PRO_RE = /(^|[-_/.])pro([-_/.]|$)/i;

export function isFlashModel(modelId) {
  return typeof modelId === 'string' && /flash/i.test(modelId);
}

export function isProModel(modelId) {
  return typeof modelId === 'string' && PRO_RE.test(modelId);
}

// 默认模型偏好：flash 优先；当前模型是 pro 且同列表有 flash 时也回退到 flash。
export function pickDefaultModel(models, current = '') {
  const list = (Array.isArray(models) ? models : []).filter((m) => typeof m === 'string' && m);
  const cur = typeof current === 'string' && list.includes(current) ? current : '';
  const flash = list.find(isFlashModel);
  if (cur && !(isProModel(cur) && flash)) return cur;
  return flash || cur || list[0] || '';
}

export function isVisionModel(providerId, modelId) {
  const preset = presetById(providerId);
  const hit = preset && preset.models.find((m) => m.id === modelId);
  if (hit) return !!hit.vision;
  return typeof modelId === 'string' && VISION_RE.test(modelId);
}
