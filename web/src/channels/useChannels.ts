import { ref, type Ref } from 'vue';

export interface ChannelWhitelistItem { channel: string; userId: string; conversationId: string }
export interface ChannelBindingItem { channel: string; userId: string; projectId: string }
export interface ChannelConversationItem { channel: string; conversationId: string; workDir: string; agentId?: string }
export interface ChannelConversationSession { key: string; channel: string; conversationId: string; name?: string; cwd: string; agentId: string; updatedAt: number; simulated?: boolean; workflowPaths?: string[]; lastWorkflowJobId?: string }
export interface ChannelLogItem { ts: number; channel: string; level: string; text: string }
export interface ChannelMessageItem {
  id: string;
  channel: string;
  userId: string;
  conversationId: string;
  conversationName: string;
  question: string;
  answer: string;
  workflowPath?: string;
  sessionId: string;
  agentId: string;
  status: string;
  simulated?: boolean;
  receivedAt: number;
  repliedAt: number;
}
export interface ChannelPluginInfo { path: string; file: string; exists: boolean; error: string | null }
export interface ChannelStatusItem {
  running: boolean; error: string | null; implemented: boolean | null; pluginPath: string;
  enabled?: boolean; plugin?: ChannelPluginInfo;
}
export interface LocalizedText { [locale: string]: string }
export interface ChannelFieldOption { value: string; label?: string | LocalizedText }
export interface ChannelFieldDef {
  key: string;
  labelKey?: string;
  label?: string | LocalizedText;
  placeholderKey?: string;
  placeholder?: string | LocalizedText;
  example?: string | LocalizedText;
  dataField?: string;
  secret?: boolean;
  type?: string;
  options?: ChannelFieldOption[];
}
export interface ChannelConfigItem {
  id: string;
  titleKey?: string;
  hintKey?: string;
  title?: string | LocalizedText;
  hint?: string | LocalizedText;
  fields: ChannelFieldDef[];
  configJson: boolean;
  configJsonLabelKey?: string;
  configJsonLabel?: string | LocalizedText;
  enabled: boolean;
  pluginPath: string;
  config: Record<string, any>;
  secretsSet: Record<string, boolean>;
  hasTest?: boolean;
  meta: Record<string, any>;
}
export interface ChannelInterfaceTestCheck {
  name: string;
  ok: boolean;
  status?: number | null;
  count?: number | null;
  invalid?: number;
  error?: string | null;
}
export interface ChannelInterfaceTestResult {
  ok: boolean;
  code?: string;
  error?: string;
  checks?: ChannelInterfaceTestCheck[];
}
export interface ChannelAuthResult {
  ok: boolean;
  code?: string;
  status?: string;
  error?: string;
  state?: Record<string, any>;
}
export interface ChannelsConfig {
  accessMode: 'whitelist' | 'all';
  whitelist: ChannelWhitelistItem[];
  bindings: ChannelBindingItem[];
  conversations: ChannelConversationItem[];
  workDir: string;
  defaultAgent: string;
  conversationSessions?: ChannelConversationSession[];
  agentSessions?: ChannelConversationSession[];
  channels: ChannelConfigItem[];
  port?: number;
  version?: string;
  status: { started: boolean; channels: Record<string, ChannelStatusItem> };
  logs: ChannelLogItem[];
}
export interface ChannelProject { id: string; name: string; root: string; exists?: boolean }
export interface ChannelSimReplies { text: string; ts?: number }
export interface ChannelSimulateResult { ok: boolean; replies: ChannelSimReplies[]; sessionId?: string; elapsedMs: number }
export interface ChannelSendResult { ok: boolean; channel?: string; conversationId?: string }
export interface ChannelJsResult { status: 'ok' | 'failed'; reply: string }
export interface ChannelJsTaskItem {
  id: string;
  name: string;
  type: string;
  cwd: string;
  enabled: boolean;
  once: boolean;
  prompt: string;
  source: string;
  createdAt: number;
  lastJobId: string;
  lastJobStatus: number | null;
  lastJobTime: number;
}
export interface ChannelJsTaskCreateResult { status: 'ok' | 'failed'; reply?: string; task?: any; job?: any }
export interface ChannelJsTasksResult { status: 'ok' | 'failed'; tasks: ChannelJsTaskItem[]; reply?: string }

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function jfetch(url: string, opt: RequestInit = {}): Promise<any> {
  const res = await fetch(url, opt);
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(j?.error || `HTTP ${res.status}`));
  return j;
}

export interface ChannelsApi {
  config: Ref<ChannelsConfig | null>;
  projects: Ref<ChannelProject[]>;
  messages: Ref<ChannelMessageItem[]>;
  load: () => Promise<void>;
  loadStatus: () => Promise<void>;
  loadMessages: (channel?: string, limit?: number) => Promise<void>;
  save: (patch: Partial<ChannelsConfig> | Record<string, any>) => Promise<ChannelsConfig>;
  start: () => Promise<ChannelsConfig>;
  stop: () => Promise<ChannelsConfig>;
  reload: () => Promise<ChannelsConfig>;
  loadProjects: () => Promise<void>;
  simulate: (payload: { channel: string; userId?: string; conversationId?: string; text: string; forward?: boolean }) => Promise<ChannelSimulateResult>;
  sendMessage: (payload: { channel: string; conversationId: string; userId?: string; text: string }) => Promise<ChannelSendResult>;
  clearSession: (payload: { channel: string; conversationId: string; agentId?: string }) => Promise<{ ok: boolean }>;
  testInterface: (payload: { channel: string; config?: Record<string, any> }) => Promise<ChannelInterfaceTestResult>;
  channelAuth: (payload: { channel: string; config?: Record<string, any>; launch?: boolean }) => Promise<ChannelAuthResult>;
  jsMessage: (payload: { text: string; userId?: string; conversationId?: string }) => Promise<ChannelJsResult>;
  jsTaskCreate: (payload: { prompt: string; workDir?: string; name?: string; once?: boolean; run?: boolean }) => Promise<ChannelJsTaskCreateResult>;
  jsTasks: () => Promise<ChannelJsTasksResult>;
  jsSkill: () => Promise<{ path: string; content: string }>;
}

export function useChannels(): ChannelsApi {
  const config = ref<ChannelsConfig | null>(null);
  const projects = ref<ChannelProject[]>([]);
  const messages = ref<ChannelMessageItem[]>([]);
  let msgReqSeq = 0;

  async function loadProjects() {
    const j = await jfetch('/api/channels/projects').catch(() => ({ projects: [] }));
    projects.value = Array.isArray(j.projects) ? j.projects : [];
  }
  async function loadMessages(channel = '', limit = 200) {
    const seq = ++msgReqSeq;
    const q = new URLSearchParams();
    if (channel) q.set('channel', channel);
    if (limit) q.set('limit', String(limit));
    const j = await jfetch(`/api/channels/messages?${q.toString()}`).catch(() => ({ messages: [] }));
    if (seq !== msgReqSeq) return;
    messages.value = Array.isArray(j.messages) ? j.messages : [];
  }
  async function load() {
    const j = await jfetch('/api/channels/config');
    config.value = j as ChannelsConfig;
    await loadProjects();
  }
  async function loadStatus() {
    const j = await jfetch('/api/channels/status').catch(() => null);
    if (!j || !config.value) return;
    config.value = {
      ...config.value,
      ...(j.status ? { status: j.status } : {}),
      ...(Array.isArray(j.logs) ? { logs: j.logs } : {}),
    };
  }
  async function save(patch: Partial<ChannelsConfig> | Record<string, any>) {
    const j = await jfetch('/api/channels/config', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(patch) });
    config.value = j as ChannelsConfig;
    return config.value;
  }
  async function start() {
    const j = await jfetch('/api/channels/start', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    config.value = j as ChannelsConfig;
    return config.value;
  }
  async function stop() {
    const j = await jfetch('/api/channels/stop', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    config.value = j as ChannelsConfig;
    return config.value;
  }
  async function reload() {
    const j = await jfetch('/api/channels/reload', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    config.value = j as ChannelsConfig;
    return config.value;
  }
  async function simulate(payload: { channel: string; userId?: string; conversationId?: string; text: string; forward?: boolean }) {
    return jfetch('/api/channels/simulate', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<ChannelSimulateResult>;
  }
  async function sendMessage(payload: { channel: string; conversationId: string; userId?: string; text: string }) {
    return jfetch('/api/channels/send', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<ChannelSendResult>;
  }
  async function clearSession(payload: { channel: string; conversationId: string; agentId?: string }) {
    return jfetch('/api/channels/session/clear', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<{ ok: boolean }>;
  }
  async function testInterface(payload: { channel: string; config?: Record<string, any> }) {
    return jfetch('/api/channels/test', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<ChannelInterfaceTestResult>;
  }
  async function channelAuth(payload: { channel: string; config?: Record<string, any>; launch?: boolean }) {
    return jfetch('/api/channels/auth', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<ChannelAuthResult>;
  }
  async function jsMessage(payload: { text: string; userId?: string; conversationId?: string }) {
    return jfetch('/api/channels/js/message', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<ChannelJsResult>;
  }
  async function jsTaskCreate(payload: { prompt: string; workDir?: string; name?: string; once?: boolean; run?: boolean }) {
    return jfetch('/api/channels/js/task', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }) as Promise<ChannelJsTaskCreateResult>;
  }
  async function jsTasks() {
    return jfetch('/api/channels/js/tasks') as Promise<ChannelJsTasksResult>;
  }
  async function jsSkill() {
    return jfetch('/api/channels/js/skill') as Promise<{ path: string; content: string }>;
  }
  return { config, projects, messages, load, loadStatus, loadMessages, save, start, stop, reload, loadProjects, simulate, sendMessage, clearSession, testInterface, channelAuth, jsMessage, jsTaskCreate, jsTasks, jsSkill };
}
