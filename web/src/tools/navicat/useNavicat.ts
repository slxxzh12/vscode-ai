import { ref, type Ref } from 'vue';
import { requestPickFolder } from '../../pickFolder';

export type NavicatType = 'mysql' | 'postgres' | 'sqlite' | 'redis';

export type NavicatProfile = {
  id?: string;
  name: string;
  type: NavicatType;
  host: string;
  port: string;
  user: string;
  database: string;
  folderId?: string;
  options?: { ssl?: boolean };
  hasPassword?: boolean;
  password?: string;
  updatedAt?: string;
};

export type NavicatFolder = {
  id: string;
  name: string;
  parentId?: string;
  kind?: 'folder' | 'disk';
  createdAt?: string;
  updatedAt?: string;
};

export type ExecResult = {
  columns: string[];
  rows: unknown[][];
  affected: number | null;
  truncated: boolean;
  durationMs: number;
  raw?: string;
};

export type ExecOutcome = { needConfirm: boolean; result?: ExecResult };

export type NavicatHistoryItem = {
  id: string;
  sql: string;
  profileId?: string;
  profileName?: string;
  database?: string;
  createdAt: number;
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function jfetch(url: string, opt: RequestInit = {}): Promise<any> {
  const res = await fetch(url, opt);
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(j?.message || j?.error || `HTTP ${res.status}`));
  return j;
}

export function quoteIdent(type: NavicatType, name: string): string {
  const q = type === 'mysql' ? '`' : '"';
  return q + String(name ?? '').split(q).join(q + q) + q;
}

export function useNavicat(): {
  profiles: Ref<NavicatProfile[]>;
  folders: Ref<NavicatFolder[]>;
  history: Ref<NavicatHistoryItem[]>;
  load: () => Promise<void>;
  loadHistory: () => Promise<void>;
  addHistory: (sql: string, profileId?: string, database?: string) => Promise<NavicatHistoryItem | null>;
  removeHistory: (id: string) => Promise<void>;
  save: (p: NavicatProfile) => Promise<NavicatProfile>;
  remove: (id: string) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  moveProfile: (id: string, folderId: string) => Promise<void>;
  createFolder: (name: string, parentId?: string, kind?: 'folder' | 'disk') => Promise<NavicatFolder>;
  renameFolder: (id: string, name: string) => Promise<void>;
  removeFolder: (id: string) => Promise<void>;
  test: (p: { id?: string } | { profile: NavicatProfile }) => Promise<void>;
  exec: (id: string, sql: string, database?: string, confirm?: boolean) => Promise<ExecOutcome>;
  reveal: (id: string) => Promise<string>;
  connstr: (id: string, withPassword: boolean) => Promise<string>;
  exportNcx: (ids: string[]) => Promise<string>;
  exportData: (ids: string[], n: number, formats: string[], databases?: Record<string, string>, sample?: boolean) => Promise<Blob>;
  startExport: (ids: string[], n: number, formats: string[], databases?: Record<string, string>, sample?: boolean, outDir?: string) => Promise<string>;
  exportJob: (id: string) => Promise<{ status: string; progress: any; errors: string[]; errorsCount: number; error: string; outputDir: string }>;
  cancelExport: (id: string) => Promise<void>;
  downloadExport: (id: string) => Promise<Blob>;
  listDatabases: (id: string) => Promise<string[]>;
  listTables: (id: string, database: string) => Promise<string[]>;
  pickFile: () => Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }>;
  pickFolder: () => Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }>;
} {
  const profiles = ref<NavicatProfile[]>([]);
  const folders = ref<NavicatFolder[]>([]);
  const history = ref<NavicatHistoryItem[]>([]);

  async function load(): Promise<void> {
    try {
      const [pj, fj] = await Promise.all([
        jfetch('/api/navicat/profiles'),
        jfetch('/api/navicat/folders').catch(() => ({ items: [] })),
      ]);
      profiles.value = Array.isArray(pj.items) ? pj.items : [];
      folders.value = Array.isArray(fj.items) ? fj.items : [];
    } catch { /* 列表失败不阻�?*/ }
  }

  async function loadHistory(): Promise<void> {
    try {
      const j = await jfetch('/api/navicat/history');
      history.value = Array.isArray(j.items) ? j.items : [];
    } catch { /* 历史失败不阻断 */ }
  }

  async function addHistory(sql: string, profileId = '', database = ''): Promise<NavicatHistoryItem | null> {
    try {
      const j = await jfetch('/api/navicat/history', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ sql, profileId, database }),
      });
      const item = j?.item ? (j.item as NavicatHistoryItem) : null;
      if (item) history.value = [item, ...history.value.filter((x) => String(x.id) !== String(item.id))];
      return item;
    } catch { return null; }
  }

  async function removeHistory(id: string): Promise<void> {
    await jfetch(`/api/navicat/history?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    history.value = history.value.filter((x) => String(x.id) !== String(id));
  }

  async function save(p: NavicatProfile): Promise<NavicatProfile> {
    const j = await jfetch('/api/navicat/profiles', {
      method: p.id ? 'PATCH' : 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(p),
    });
    await load();
    return j.item as NavicatProfile;
  }

  async function remove(id: string): Promise<void> {
    await jfetch(`/api/navicat/profiles?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
  }

  async function rename(id: string, name: string): Promise<void> {
    await jfetch('/api/navicat/profiles', { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ id, name }) });
    await load();
  }

  async function moveProfile(id: string, folderId: string): Promise<void> {
    await jfetch('/api/navicat/move', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ id, folderId }) });
    await load();
  }

  async function createFolder(name: string, parentId = '', kind: 'folder' | 'disk' = 'folder'): Promise<NavicatFolder> {
    const j = await jfetch('/api/navicat/folders', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name, parentId, kind }) });
    await load();
    return j.item as NavicatFolder;
  }

  async function renameFolder(id: string, name: string): Promise<void> {
    await jfetch('/api/navicat/folders', { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ id, name }) });
    await load();
  }

  async function removeFolder(id: string): Promise<void> {
    await jfetch(`/api/navicat/folders?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
  }

  async function test(p: { id?: string } | { profile: NavicatProfile }): Promise<void> {
    await jfetch('/api/navicat/test', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(p) });
  }

  async function exec(id: string, sql: string, database = '', confirm = false): Promise<ExecOutcome> {
    const j = await jfetch('/api/navicat/exec', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ id, sql, database, confirm }) });
    if (j.needConfirm) return { needConfirm: true };
    return { needConfirm: false, result: j.result as ExecResult };
  }

  async function reveal(id: string): Promise<string> {
    const j = await jfetch('/api/navicat/reveal', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ id }) });
    return String(j.password || '');
  }

  async function connstr(id: string, withPassword: boolean): Promise<string> {
    const j = await jfetch('/api/navicat/connstr', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ id, withPassword }) });
    return String(j.text || '');
  }

  async function exportNcx(ids: string[]): Promise<string> {
    const j = await jfetch('/api/navicat/ncx', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ids }) });
    return String(j.xml || '');
  }

  async function exportData(ids: string[], n: number, formats: string[], databases: Record<string, string> = {}, sample = true): Promise<Blob> {
    const res = await fetch('/api/navicat/export', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ids, n, formats, databases, sample }),
    });
    if (!res.ok) {
      const j: any = await res.json().catch(() => ({}));
      throw new Error(String(j?.message || j?.error || `HTTP ${res.status}`));
    }
    return res.blob();
  }

  async function startExport(ids: string[], n: number, formats: string[], databases: Record<string, string> = {}, sample = true, outDir = ''): Promise<string> {
    const j = await jfetch('/api/navicat/export', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ids, n, formats, databases, sample, outDir, async: true }),
    });
    return String(j?.jobId || '');
  }

  async function exportJob(id: string): Promise<{ status: string; progress: any; errors: string[]; errorsCount: number; error: string; outputDir: string }> {
    const j = await jfetch(`/api/navicat/export/jobs/${encodeURIComponent(id)}`);
    return {
      status: String(j?.status || ''),
      progress: j?.progress || {},
      errors: Array.isArray(j?.errors) ? j.errors.map(String) : [],
      errorsCount: Number(j?.errorsCount) || 0,
      error: String(j?.error || ''),
      outputDir: String(j?.outputDir || ''),
    };
  }

  async function cancelExport(id: string): Promise<void> {
    await jfetch(`/api/navicat/export/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: JSON_HEADERS, body: '{}' });
  }

  async function downloadExport(id: string): Promise<Blob> {
    const res = await fetch(`/api/navicat/export/jobs/${encodeURIComponent(id)}/download`);
    if (!res.ok) {
      const j: any = await res.json().catch(() => ({}));
      throw new Error(String(j?.error || `HTTP ${res.status}`));
    }
    return res.blob();
  }

  async function listDatabases(id: string): Promise<string[]> {
    const j = await jfetch(`/api/navicat/schema/databases?id=${encodeURIComponent(id)}`);
    return Array.isArray(j.items) ? j.items.map(String) : [];
  }

  async function listTables(id: string, database: string): Promise<string[]> {
    const q = new URLSearchParams({ id, database: database || '' });
    const j = await jfetch(`/api/navicat/schema/tables?${q.toString()}`);
    return Array.isArray(j.items) ? j.items.map(String) : [];
  }

  async function pickFile(): Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }> {
    return jfetch('/api/navicat/pick-file', { method: 'POST', headers: JSON_HEADERS, body: '{}' });
  }

  async function pickFolder(): Promise<{ path?: string; cancelled?: boolean; error?: string; message?: string }> {
    return requestPickFolder('/api/projects/pick');
  }

  return { profiles, folders, history, load, loadHistory, addHistory, removeHistory, save, remove, rename, moveProfile, createFolder, renameFolder, removeFolder, test, exec, reveal, connstr, exportNcx, exportData, startExport, exportJob, cancelExport, downloadExport, listDatabases, listTables, pickFile, pickFolder };
}
