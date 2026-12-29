import type { OpencodeConfigFile, JsProxyEndpoint } from './opencodeConfig';

export interface ProviderSelection { id: string; name?: string; baseURL?: string; apiKey: string; models: string[]; modelVision?: Record<string, boolean>; jsProxy?: boolean }

export interface LlmToken { id: string; employeeId: string; jwt: string; iat: number; exp: number; jti: string; revoked: boolean; lastUsedAt?: number; uses?: number; }
export interface LlmProvider { id: string; name: string; baseURL: string; hasKey: boolean; models: string[]; jsProxy?: boolean; basePath?: string; }
export interface LlmPluginEntry { file: string; name: string; priority: number; error: string | null; }
export interface LlmStatus {
  vault: { initialized: boolean; unlocked: boolean };
  enabled: boolean;
  host: string;
  port: number;
  defaultProvider: string | null;
  providers: LlmProvider[];
  jsProxyEndpoints?: JsProxyEndpoint[];
  jsProxyModels?: Record<string, string[]>;
  jsProxyName?: string;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as any).message || (body as any).error || `HTTP ${res.status}`);
  return body as T;
}
const post = <T>(url: string, obj: unknown) =>
  json<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

export function useLlm() {
  return {
    status: () => json<LlmStatus>('/api/llm-admin/status'),
    vaultInit: (passphrase: string) => post('/api/llm-admin/vault/init', { passphrase }),
    vaultUnlock: (passphrase: string) => post('/api/llm-admin/vault/unlock', { passphrase }),
    vaultLock: () => post('/api/llm-admin/vault/lock', {}),
    vaultPassphrase: (oldP: string, newP: string) => post('/api/llm-admin/vault/passphrase', { old: oldP, new: newP }),
    vaultReset: () => post<{ ok: boolean; vault: { initialized: boolean; unlocked: boolean } }>('/api/llm-admin/vault/reset', {}),
    setEnabled: (enabled: boolean) => post<{ enabled: boolean }>('/api/llm-admin/enabled', { enabled }),
    plugins: () => json<{ entries: LlmPluginEntry[]; dir: string | null; defaultDir?: string | null; defaultFile?: string | null; dataDir?: string | null; uploaded?: boolean; template: string; defaultTemplate?: string }>('/api/llm-admin/plugins'),
    createPluginExample: () => post<{ entries: LlmPluginEntry[]; file: string }>('/api/llm-admin/plugins/example', {}),
    revealPlugins: () => post<{ ok: boolean }>('/api/llm-admin/plugins/reveal', {}),
    reloadPlugins: () => post<{ entries: LlmPluginEntry[] }>('/api/llm-admin/plugins/reload', {}),
    uploadPlugin: async (file: Blob): Promise<{ ok: boolean; entries: LlmPluginEntry[]; file: string; dir?: string }> => {
      const res = await fetch('/api/llm-admin/plugins/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as any).message || (body as any).error || `HTTP ${res.status}`);
      return body as { ok: boolean; entries: LlmPluginEntry[]; file: string; dir?: string };
    },
    config: (token: string, selections: { id: string; models: string[] }[], detailLog = false) => {
      const q = new URLSearchParams({ token });
      for (const sel of selections) for (const m of sel.models) { q.append('pid', sel.id); q.append('model', m); }
      if (detailLog) q.set('log', 'debug');
      return json<{ config: string }>(`/api/llm-admin/opencode-config?${q.toString()}`);
    },
    opencodeConfig: () => json<OpencodeConfigFile>('/api/llm-admin/opencode'),
    providerKeys: (id: string) => json<{ id: string; baseURL: string; apiKey: string; apiKeys: string[] }>(`/api/llm-admin/provider-keys?provider=${encodeURIComponent(id)}`),
    saveOpencodeConfig: (payload: { providers: ProviderSelection[]; remove: string[]; model: string }) =>
      post<{ ok: boolean; path: string; backups: string[]; config: unknown; skipped: string[] }>('/api/llm-admin/opencode', payload),
    applyOpencodeConfig: (payload: { token: string; providers: { id: string; models: string[] }[] }) =>
      post<{ ok: boolean; path: string; backups: string[]; providers: string[] }>('/api/llm-admin/opencode-apply', payload),
  };
}
