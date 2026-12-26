import { ref, type Ref } from 'vue';

export interface ChannelWhitelistItem { channel: string; userId: string; conversationId: string }
export interface ChannelBindingItem { channel: string; userId: string; projectId: string }
export interface ChannelConversationItem { channel: string; conversationId: string; workDir: string }
export interface ChannelConversationSession { key: string; channel: string; conversationId: string; cwd: string; agentId: string; updatedAt: number }
export interface ChannelLogItem { ts: number; channel: string; level: string; text: string }
export interface ChannelMessageItem {
  id: string;
  channel: string;
  userId: string;
  conversationId: string;
  conversationName: string;
  question: string;
  answer: string;
  sessionId: string;
  agentId: string;
  status: string;
  receivedAt: number;
  repliedAt: number;
}
export interface ChannelPluginInfo { path: string; file: string; exists: boolean; error: string | null }
export interface ChannelStatusItem {
  running: boolean; error: string | null; implemented: boolean | null; pluginPath: string;
  enabled?: boolean; plugin?: ChannelPluginInfo;
}
export interface LocalizedText { [locale: string]: string }
export interface ChannelFieldDef {
  key: string;
  labelKey?: string;
  label?: string | LocalizedText;
  placeholderKey?: string;
  placeholder?: string | LocalizedText;
  dataField?: string;
  secret?: boolean;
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
  meta: Record<string, any>;
}
export interface ChannelsConfig {
  accessMode: 'whitelist' | 'all';
  whitelist: ChannelWhitelistItem[];
  bindings: ChannelBindingItem[];
  conversations: ChannelConversationItem[];
  workDir: string;
  defaultAgent: string;
  conversationSessions?: ChannelConversationSession[];
  channels: ChannelConfigItem[];
  status: { started: boolean; channels: Record<string, ChannelStatusItem> };
  logs: ChannelLogItem[];
}
export interface ChannelProject { id: string; name: string; root: string; exists?: boolean }
export interface ChannelSimReplies { text: string; ts?: number }
export interface ChannelSimulateResult { ok: boolean; replies: ChannelSimReplies[]; sessionId?: string; elapsedMs: number }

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
  loadMessages: (channel?: string, limit?: number) => Promise<void>;
  save: (patch: Partial<ChannelsConfig> | Record<string, any>) => Promise<ChannelsConfig>;
  start: () => Promise<ChannelsConfig>;
  stop: () => Promise<ChannelsConfig>;
  reload: () => Promise<ChannelsConfig>;
  loadProjects: () => Promise<void>;
  simulate: (payload: { channel: string; userId?: string; conversationId?: string; text: string; forward?: boolean }) => Promise<ChannelSimulateResult>;
}

export function useChannels(): ChannelsApi {
  const config = ref<ChannelsConfig | null>(null);
  const projects = ref<ChannelProject[]>([]);
  const messages = ref<ChannelMessageItem[]>([]);

  async function loadProjects() {
    const j = await jfetch('/api/channels/projects').catch(() => ({ projects: [] }));
    projects.value = Array.isArray(j.projects) ? j.projects : [];
  }
  async function loadMessages(channel = '', limit = 200) {
    const q = new URLSearchParams();
    if (channel) q.set('channel', channel);
    if (limit) q.set('limit', String(limit));
    const j = await jfetch(`/api/channels/messages?${q.toString()}`).catch(() => ({ messages: [] }));
    messages.value = Array.isArray(j.messages) ? j.messages : [];
  }
  async function load() {
    const j = await jfetch('/api/channels/config');
    config.value = j as ChannelsConfig;
    await loadProjects();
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
  return { config, projects, messages, load, loadMessages, save, start, stop, reload, loadProjects, simulate };
}
