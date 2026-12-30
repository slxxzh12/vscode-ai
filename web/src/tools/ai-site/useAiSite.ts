import { ref, type Ref } from 'vue';
import { requestPickFolder } from '../../pickFolder';

export interface AiSiteConfig {
  pluginRoot: string;
  pluginRootDefault?: boolean;
  pluginRootDefaultPath?: string;
  mode: 'port' | 'path';
  listenHost: string;
  listenPort: number;
  pathPrefix: string;
  enabled: boolean;
  requireAuth: boolean;
}
export interface AiSiteStatus { status: 'running' | 'stopped' | 'error'; error: string | null; mode?: string; enabled?: boolean }
export interface AiSitePluginField {
  key: string; label: string; type: string; required?: boolean;
  options?: string[]; default?: string; placeholder?: string; accept?: string;
  min?: number; max?: number; step?: number;
}
export interface AiSitePluginResultColumn { key: string; label: string; width?: number }
export interface AiSitePluginResultConfig {
  type?: string; rows?: string; columns?: AiSitePluginResultColumn[];
  summary?: { key: string; label?: string }[];
}
export interface AiSitePluginUi { submitText?: string; result?: AiSitePluginResultConfig }
export interface AiSitePlugin {
  name: string; type?: string; title: string; description: string; hasLogo: boolean;
  fields: AiSitePluginField[]; ui?: AiSitePluginUi | null; error: string | null;
}
export interface AiSiteRecord {
  id: string; plugin: string; pluginTitle: string; user: string;
  userInfo?: { id?: string; employeeId?: string; username?: string } | null;
  ui?: AiSitePluginUi | null;
  startedAt: number; finishedAt: number; status: string; error: string | null;
  result: any; fileUrl?: string;
}
export interface AiSiteRunResult {
  ok?: boolean; runId?: string; recordId?: string; result?: any; fileUrl?: string; error?: string; message?: string;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function jfetch(url: string, opt: RequestInit = {}): Promise<any> {
  const res = await fetch(url, opt);
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(j?.error || `HTTP ${res.status}`));
  return j;
}

export interface AiSiteApi {
  config: Ref<AiSiteConfig | null>;
  status: Ref<AiSiteStatus | null>;
  lanHost: Ref<string>;
  plugins: Ref<AiSitePlugin[]>;
  records: Ref<AiSiteRecord[]>;
  loadConfig: () => Promise<void>;
  loadPlugins: () => Promise<void>;
  load: () => Promise<void>;
  loadRecords: () => Promise<void>;
  runPlugin: (plugin: string, values: Record<string, string>, files?: Record<string, { name: string; data: string }>) => Promise<AiSiteRunResult>;
  save: (patch: Partial<AiSiteConfig>) => Promise<AiSiteConfig>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  pickFolder: () => Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }>;
  uploadPlugin: (file: File, name?: string) => Promise<{ plugin: string; items: AiSitePlugin[] }>;
}

export function useAiSite(): AiSiteApi {
  const config = ref<AiSiteConfig | null>(null);
  const status = ref<AiSiteStatus | null>(null);
  const lanHost = ref('');
  const plugins = ref<AiSitePlugin[]>([]);
  const records = ref<AiSiteRecord[]>([]);

  function applySite(j: any) {
    config.value = j.config as AiSiteConfig;
    status.value = j.status as AiSiteStatus;
    if (typeof j?.lanHost === 'string') lanHost.value = j.lanHost;
  }

  async function loadPlugins() {
    const j = await jfetch('/api/ai-site/plugins');
    plugins.value = Array.isArray(j.items) ? j.items : [];
  }

  async function loadRecords() {
    try {
      const j = await jfetch('/api/ai-site/records');
      records.value = Array.isArray(j.items) ? j.items : [];
    } catch { records.value = []; }
  }

  async function loadConfig(): Promise<void> {
    try {
      const j = await jfetch('/api/ai-site/config');
      applySite(j);
    } catch { /* ignore */ }
  }

  async function load(): Promise<void> {
    await loadConfig();
    await loadPlugins();
    await loadRecords();
  }

  function runPlugin(plugin: string, values: Record<string, string>, files?: Record<string, { name: string; data: string }>): Promise<AiSiteRunResult> {
    const body: Record<string, unknown> = { plugin, values };
    if (files && Object.keys(files).length) body.files = files;
    return jfetch('/api/ai-site/run', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  }

  async function save(patch: Partial<AiSiteConfig>): Promise<AiSiteConfig> {
    const j = await jfetch('/api/ai-site/config', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(patch) });
    applySite(j);
    await loadPlugins();
    return config.value as AiSiteConfig;
  }

  async function start(): Promise<void> {
    const j = await jfetch('/api/ai-site/start', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    applySite(j);
  }

  async function stop(): Promise<void> {
    const j = await jfetch('/api/ai-site/stop', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    applySite(j);
  }

  function pickFolder(): Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }> {
    return requestPickFolder('/api/projects/pick');
  }

  async function uploadPlugin(file: File, name?: string) {
    const q = name ? `?name=${encodeURIComponent(name)}` : '';
    const res = await fetch(`/api/ai-site/plugins/upload${q}`, { method: 'POST', body: file });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j?.ok) throw new Error(String(j?.error || `HTTP ${res.status}`));
    if (Array.isArray(j.items)) plugins.value = j.items;
    else await loadPlugins();
    return { plugin: String(j.plugin || ''), items: plugins.value };
  }

  return { config, status, lanHost, plugins, records, loadConfig, loadPlugins, load, loadRecords, runPlugin, save, start, stop, pickFolder, uploadPlugin };
}
