import { ref } from 'vue';
import { isSameOriginParent } from '../embed';

export interface SchedulerPromptIntent {
  prompt: string;
  run: boolean;
  hideInput: boolean;
}

export const pendingSchedulerPrompt = ref<SchedulerPromptIntent | null>(null);

export function requestSchedulerPrompt(prompt: string, run = false, hideInput = false) {
  pendingSchedulerPrompt.value = { prompt, run, hideInput };
}

export function clearSchedulerPrompt() {
  pendingSchedulerPrompt.value = null;
}

export function decodePromptBase64(raw: string): string {
  let b64 = raw.replace(/ /g, '+').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function parseSchedulerPromptFromSearch(search: string): SchedulerPromptIntent | null {
  const sp = new URLSearchParams(search);
  const raw = sp.get('aiPrompt') ?? sp.get('prompt');
  if (!raw) return null;
  let prompt = '';
  try { prompt = decodePromptBase64(raw); } catch { return null; }
  if (!prompt.trim()) return null;
  const auto = (sp.get('run') ?? sp.get('autorun') ?? '').toLowerCase();
  const hide = (sp.get('hideInput') ?? sp.get('hide') ?? '').toLowerCase();
  return {
    prompt,
    run: auto === '1' || auto === 'true' || auto === 'yes',
    hideInput: hide === '1' || hide === 'true' || hide === 'yes',
  };
}

export const SCHEDULER_PROMPT_PARAMS = ['aiPrompt', 'prompt', 'run', 'autorun', 'hideInput', 'hide'];

export interface SchedulerEditIntent {
  taskId: string;
  promptId: string;
  promptHash: string;
  prompt: string;
}

export const pendingSchedulerEdit = ref<SchedulerEditIntent | null>(null);

export function requestSchedulerEdit(intent: SchedulerEditIntent) {
  pendingSchedulerEdit.value = intent;
}

export function clearSchedulerEdit() {
  pendingSchedulerEdit.value = null;
}

export function parseSchedulerEditFromSearch(search: string): SchedulerEditIntent | null {
  const sp = new URLSearchParams(search);
  const taskId = (sp.get('editTask') || '').trim();
  if (!taskId) return null;
  let prompt = '';
  const raw = sp.get('prompt');
  if (raw) {
    try { prompt = decodePromptBase64(raw); } catch { prompt = ''; }
  }
  let promptId = (sp.get('promptId') || '').trim();
  let promptHash = (sp.get('promptHash') || '').trim();
  // 三个参数只取一个：原文 > 提示词 ID > 提示词 Hash
  if (prompt.trim()) { promptId = ''; promptHash = ''; }
  else if (promptId) promptHash = '';
  return { taskId, promptId, promptHash, prompt };
}

export const SCHEDULER_EDIT_PARAMS = ['editTask', 'promptId', 'promptHash', 'prompt'];

export interface SchedulerOpenIntent {
  taskId?: string;
  jobId?: string;
  selectOnly?: boolean;
  type?: string;
}

// 从其它页面跳回「定时任务 → 任务队列」并定位到某作业（如流水线自动提交的 US）。
export const pendingSchedulerOpen = ref<SchedulerOpenIntent | null>(null);

export const SCHEDULER_OPEN_PARAMS = ['schedTaskId', 'schedJobId', 'schedSelectOnly', 'schedType'];

export function parseSchedulerOpenFromSearch(search: string): SchedulerOpenIntent | null {
  const sp = new URLSearchParams(search);
  const taskId = (sp.get('schedTaskId') || '').trim();
  const jobId = (sp.get('schedJobId') || '').trim();
  const type = (sp.get('schedType') || '').trim();
  if (!taskId && !jobId && !type) return null;
  const sel = (sp.get('schedSelectOnly') || '').toLowerCase();
  return {
    taskId,
    jobId,
    selectOnly: sel === '1' || sel === 'true' || sel === 'yes',
    ...(type ? { type } : {}),
  };
}

export function schedulerOpenUrl(intent: SchedulerOpenIntent, href: string): string {
  const u = new URL(href);
  for (const k of SCHEDULER_OPEN_PARAMS) u.searchParams.delete(k);
  if (intent.taskId) u.searchParams.set('schedTaskId', String(intent.taskId));
  if (intent.jobId) u.searchParams.set('schedJobId', String(intent.jobId));
  if (intent.selectOnly) u.searchParams.set('schedSelectOnly', '1');
  if (intent.type) u.searchParams.set('schedType', String(intent.type));
  return `${u.pathname}${u.search}${u.hash}`;
}

export function clearSchedulerOpenUrl() {
  try {
    if (typeof window === 'undefined' || !window.location) return;
    const u = new URL(window.location.href);
    let dirty = false;
    for (const k of SCHEDULER_OPEN_PARAMS) {
      if (u.searchParams.has(k)) { u.searchParams.delete(k); dirty = true; }
    }
    if (dirty) window.history.replaceState({}, '', `${u.pathname}${u.search}${u.hash}`);
  } catch { /* ignore */ }
}

export function requestSchedulerOpen(intent: SchedulerOpenIntent) {
  pendingSchedulerOpen.value = { ...intent };
  try {
    if (typeof window === 'undefined') return;
    if (window.parent && window.parent !== window && isSameOriginParent()) {
      window.parent.postMessage({ type: 'df-scheduler-open', intent: { ...intent } }, window.location.origin);
    }
  } catch { /* ignore */ }
  try {
    if (typeof window === 'undefined' || !window.location) return;
    const next = schedulerOpenUrl(intent, window.location.href);
    const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== cur) window.history.replaceState({}, '', next);
  } catch { /* ignore */ }
}

export function clearSchedulerOpen() {
  pendingSchedulerOpen.value = null;
}
