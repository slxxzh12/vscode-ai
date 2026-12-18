async function api(method: string, path: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export interface PipelineConfig { autoDev: boolean; autoMerge: boolean; baseBranch?: string; gitProvider?: string; detectStartDate?: string; gateCheck?: boolean }

export interface PipelineEntry { id: string; name: string; nameCustom?: boolean; solutionDir: string; codeDir: string; config: PipelineConfig }
export interface PipelineList { activeId: string; pipelines: PipelineEntry[] }

// 多流水线（多代码仓）：列表 / 新建 / 更新 / 删除 / 切换活动仓
export function listPipelines(): Promise<PipelineList> {
  return api('GET', '/api/pipeline/pipelines');
}
export function createPipeline(input: { name?: string; solutionDir?: string; codeDir?: string } = {}): Promise<any> {
  return api('POST', '/api/pipeline/pipelines', input);
}
export function updatePipeline(id: string, patch: { name?: string; nameCustom?: boolean; solutionDir?: string; codeDir?: string }): Promise<any> {
  return api('POST', '/api/pipeline/pipelines/update', { id, ...patch });
}
export function removePipeline(id: string): Promise<any> {
  return api('POST', '/api/pipeline/pipelines/remove', { id });
}
export function setActivePipeline(id: string, opts: { enabled?: boolean } = {}): Promise<any> {
  return api('POST', '/api/pipeline/active', { id, ...opts });
}

export function loadPipelineConfig(): Promise<PipelineConfig> {
  return api('GET', '/api/pipeline/config');
}

export function savePipelineConfig(input: Partial<PipelineConfig>): Promise<PipelineConfig> {
  return api('POST', '/api/pipeline/config', input);
}

export function retryPipelineUs(us: string): Promise<{ ok: boolean }> {
  return api('POST', '/api/pipeline/retry', { us });
}

export interface PipelineUsItem {
  status: string; attempts: number; lastJobId: string | null; branch: string | null; commit: string | null;
  error: string | null; lastRunAt: number | null; prUrl: string | null; mergeStatus: string | null;
  docAuthor?: string | null;
}
export interface PipelineState {
  solutionDir: string;
  items: Record<string, PipelineUsItem>;
  baseline: string[];
  revs: Record<string, string>;
}

export function loadPipelineState(id?: string): Promise<PipelineState> {
  const qs = id ? `?id=${encodeURIComponent(id)}` : '';
  return api('GET', `/api/pipeline/state${qs}`);
}

export interface CodeRepoFetchResult {
  ok?: boolean;
  url?: string | null;
  source?: 'readme' | 'manual' | 'none';
  path?: string;
  layout?: 'subdir' | 'root';
  action?: 'cloned' | 'pulled' | 'exists' | 'skipped';
  reason?: 'has-code' | 'no-readme' | 'no-url' | 'bad-url' | null;
  message?: string | null;
  error?: string;
  originMismatch?: boolean;
  origin?: string | null;
  expectedUrl?: string | null;
}

// 读取文档仓 README 识别代码仓地址，并 clone/pull 到 <base>/code（或根目录布局）。
// 失败时后端返回错误码，这里保留错误体而不抛出，便于 UI 展示可读原因。
export async function fetchCodeRepo(
  base: string,
  opts: { url?: string; layout?: 'auto' | 'subdir' | 'root' } = {},
): Promise<CodeRepoFetchResult> {
  const res = await fetch('/api/pipeline/code-repo/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base, url: opts.url, layout: opts.layout || 'auto' }),
  });
  return res.json().catch(() => ({}));
}

export interface InitRepoResult {
  url: string | null;
  name: string | null;
  path: string | null;
  action: 'cloned' | 'pulled' | 'exists' | 'skipped' | 'failed';
  reason?: string | null;
  originMismatch?: boolean;
  error?: string | null;
  message?: string;
}

export interface InitPhase {
  id: 'readme' | 'clone' | 'init' | 'generate';
  status: 'pending' | 'done' | 'fallback' | 'skipped' | 'failed';
  reason?: string | null;
  error?: string | null;
  source?: 'agent' | 'regex' | 'none';
  urls?: string[];
  codeDir?: string;
  repos?: InitRepoResult[];
  createdDirs?: number;
  created?: number;
  skipped?: number;
  agents?: unknown;
  rules?: { copied?: number; skipped?: number };
}

export interface InitJobResult {
  ok?: boolean;
  base?: string;
  phases?: InitPhase[];
  warnings?: string[];
  errors?: string[];
}

export interface InitStartResult {
  ok?: boolean;
  jobId?: string | null;
  taskId?: string | null;
  deduped?: boolean;
  error?: string;
}

export interface InitStatusResult {
  jobId?: string;
  taskId?: string | null;
  status?: number;
  result?: InitJobResult;
  error?: string;
}

export function startInit(base: string): Promise<InitStartResult> {
  return api('POST', '/api/pipeline/init', { base });
}

export function getInitStatus(opts: { jobId?: string; base?: string }): Promise<InitStatusResult> {
  const q = new URLSearchParams();
  if (opts.jobId) q.set('jobId', opts.jobId);
  else if (opts.base) q.set('base', opts.base);
  return api('GET', `/api/pipeline/init/status?${q.toString()}`);
}
