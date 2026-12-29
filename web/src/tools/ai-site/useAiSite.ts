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
  options?: string[]; default?: string; placeholder?: string;
  min?: number; max?: number; step?: number;
}
export interface AiSitePlugin { name: string; type?: string; title: string; description: string; hasLogo: boolean; fields: AiSitePluginField[]; error: string | null }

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
  plugins: Ref<AiSitePlugin[]>;
  load: () => Promise<void>;
  save: (patch: Partial<AiSiteConfig>) => Promise<AiSiteConfig>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  pickFolder: () => Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }>;
  uploadPlugin: (file: File, name?: string) => Promise<{ plugin: string; items: AiSitePlugin[] }>;
}

export function useAiSite(): AiSiteApi {
  const config = ref<AiSiteConfig | null>(null);
  const status = ref<AiSiteStatus | null>(null);
  const plugins = ref<AiSitePlugin[]>([]);

  async function loadPlugins() {
    const j = await jfetch('/api/ai-site/plugins');
    plugins.value = Array.isArray(j.items) ? j.items : [];
  }

  async function load(): Promise<void> {
    const j = await jfetch('/api/ai-site/config');
    config.value = j.config as AiSiteConfig;
    status.value = j.status as AiSiteStatus;
    await loadPlugins();
  }

  async function save(patch: Partial<AiSiteConfig>): Promise<AiSiteConfig> {
    const j = await jfetch('/api/ai-site/config', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(patch) });
    config.value = j.config as AiSiteConfig;
    status.value = j.status as AiSiteStatus;
    await loadPlugins();
    return config.value;
  }

  async function start(): Promise<void> {
    const j = await jfetch('/api/ai-site/start', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    config.value = j.config as AiSiteConfig;
    status.value = j.status as AiSiteStatus;
  }

  async function stop(): Promise<void> {
    const j = await jfetch('/api/ai-site/stop', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    config.value = j.config as AiSiteConfig;
    status.value = j.status as AiSiteStatus;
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

  return { config, status, plugins, load, save, start, stop, pickFolder, uploadPlugin };
}
