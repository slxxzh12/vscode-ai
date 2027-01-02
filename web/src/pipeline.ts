const RETRY_DELAYS = [300, 800];

async function api(method: string, path: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let attempt = 0;
  for (;;) {
    let res: Response;
    try {
      res = await fetch(path, init);
    } catch (e) {
      if (attempt < RETRY_DELAYS.length) { await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt++])); continue; }
      throw e;
    }
    const text = await res.text();
    // 开发环境后端热重启时，Vite 代理会返回空体的 5xx；短延迟重试避免直接报 internal error。
    if (res.status >= 500 && attempt < RETRY_DELAYS.length && !/^\s*\{/.test(text)) {
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt++]));
      continue;
    }
    let data: any = {};
    if (text) {
      try { data = JSON.parse(text); } catch { throw new Error(res.ok ? text : (res.statusText || `HTTP ${res.status}`)); }
    }
    if (!res.ok) throw new Error(data.message || data.error || res.statusText || `HTTP ${res.status}`);
    return data;
  }
}

export interface PipelineConfig { autoDev: boolean; autoMerge: boolean; watch?: boolean; baseBranch?: string; gitProvider?: string; detectStartDate?: string; gateCheck?: boolean }

export interface SelfVerifyRunResult {
  ok?: boolean;
  error?: string;
  setup?: { ok?: boolean; files?: any[]; commands?: any[]; error?: string; detail?: string };
  docs?: string[];
  taskId?: string;
  jobId?: string;
  runError?: string;
}

export function runSelfVerify(input: { verifyDir: string; codeDir: string }): Promise<SelfVerifyRunResult> {
  return api('POST', '/api/pipeline/self-verify/run', input);
}

export interface SolutionLatestResult { ok?: boolean; dir?: string; latestAt?: number; source?: string; error?: string }

export function getSolutionLatest(dir: string): Promise<SolutionLatestResult> {
  return api('GET', `/api/pipeline/solution-latest?${new URLSearchParams({ dir }).toString()}`);
}

export interface PipelineEntry { id: string; name: string; nameCustom?: boolean; solutionDir: string; codeDir: string; verifyDir?: string; config: PipelineConfig }
export interface PipelineList { activeId: string; pipelines: PipelineEntry[] }

// 多流水线（多代码仓）：列表 / 新建 / 更新 / 删除 / 切换活动仓
export function listPipelines(): Promise<PipelineList> {
  return api('GET', '/api/pipeline/pipelines');
}
export function createPipeline(input: { name?: string; solutionDir?: string; codeDir?: string; verifyDir?: string } = {}): Promise<any> {
  return api('POST', '/api/pipeline/pipelines', input);
}
export function updatePipeline(id: string, patch: { name?: string; nameCustom?: boolean; solutionDir?: string; codeDir?: string; verifyDir?: string }): Promise<any> {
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
  docAuthor?: string | null; queuedAt?: number | null; finishedAt?: number | null; gateBlocked?: boolean;
  mergeProvider?: string | null; docRev?: string | null;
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
  branch?: string | null;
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
  source?: 'manual' | 'agent' | 'regex' | 'ai' | 'none';
  urls?: string[];
  codeDir?: string;
  repos?: InitRepoResult[];
  createdDirs?: number;
  created?: number;
  skipped?: number;
  agents?: unknown;
  rules?: { copied?: number; skipped?: number };
  sessionId?: string;
}

export interface InitJobResult {
  ok?: boolean;
  base?: string;
  phases?: InitPhase[];
  warnings?: string[];
  errors?: string[];
  gitProvider?: string;
  workflowPath?: string;
  agentSessionId?: string;
  agentId?: string;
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
  lastUpdateTime?: number;
  result?: InitJobResult;
  error?: string;
}

export function startInit(
  base: string,
  repos: { url: string; branch?: string }[] = [],
): Promise<InitStartResult> {
  return api('POST', '/api/pipeline/init', repos.length ? { base, repos } : { base });
}

export function getInitStatus(opts: { jobId?: string; base?: string }): Promise<InitStatusResult> {
  const q = new URLSearchParams();
  if (opts.jobId) q.set('jobId', opts.jobId);
  else if (opts.base) q.set('base', opts.base);
  return api('GET', `/api/pipeline/init/status?${q.toString()}`);
}

export function getInitDone(base: string): Promise<{ done?: boolean }> {
  const q = new URLSearchParams({ base });
  return api('GET', `/api/pipeline/init/done?${q.toString()}`);
}

export interface DocAnalyzeRepo {
  url: string;
  branch?: string | null;
  branchSource?: string;
  name?: string | null;
  localPath?: string | null;
  targetDir?: string | null;
  exists?: boolean;
}

export interface DocAnalyzeDetectResult {
  ok?: boolean;
  base?: string;
  slots?: Record<string, string>;
  sources?: Record<string, string>;
  missing?: string[];
  codePath?: string;
  repos?: DocAnalyzeRepo[];
  warnings?: string[];
  errors?: string[];
  error?: string | null;
  gitProvider?: string;
  workflowPath?: string;
  agentSessionId?: string;
  agentId?: string;
}

export interface DocAnalyzeAppliedRepo {
  url: string;
  name?: string | null;
  branch?: string | null;
  path?: string | null;
  action: 'cloned' | 'pulled' | 'exists' | 'skipped' | 'failed';
  reason?: string | null;
  error?: string | null;
}

export interface DocAnalyzeApplyResult {
  ok?: boolean;
  base?: string;
  codePath?: string;
  repos?: DocAnalyzeAppliedRepo[];
  agentsMd?: { updated?: boolean; file?: string };
  warnings?: string[];
  errors?: string[];
  error?: string | null;
  gitProvider?: string;
}

export interface DocAuditIssue {
  doc: string;
  issue: string;
  suggestion: string;
}

export interface DocAuditUtil {
  path: string;
  purpose: string;
}

export interface DocAuditProposedChange {
  file: string;
  reason: string;
}

export interface DocAuditReport {
  summary: string;
  docsIssues: DocAuditIssue[];
  utils: DocAuditUtil[];
  reuseGuidelines: string[];
  proposedChanges: DocAuditProposedChange[];
}

export interface DocAuditResult {
  ok?: boolean;
  error?: string | null;
  base?: string;
  docsPath?: string;
  codePath?: string;
  report?: DocAuditReport;
  summary?: string;
  updatedFiles?: string[];
  workflowPath?: string;
  agentSessionId?: string;
  agentId?: string;
}

export interface DocAnalyzeStatusResult {
  jobId?: string;
  taskId?: string | null;
  status?: number;
  lastUpdateTime?: number;
  result?: DocAnalyzeDetectResult & DocAnalyzeApplyResult & DocAuditResult;
  error?: string;
}

export function startDocAudit(base: string, codePath?: string): Promise<InitStartResult> {
  return api('POST', '/api/pipeline/doc-analyze/audit', codePath ? { base, codePath } : { base });
}

export function applyDocAudit(base: string, report: DocAuditReport, codePath?: string): Promise<InitStartResult> {
  return api('POST', '/api/pipeline/doc-analyze/audit/apply', { base, report, ...(codePath ? { codePath } : {}) });
}

export function startDocAnalyze(base: string): Promise<InitStartResult> {
  return api('POST', '/api/pipeline/doc-analyze', { base });
}

export interface PipelineScanResult {
  ok?: boolean;
  id?: string;
  solutionDir?: string;
  targets?: string[];
  enqueued?: Array<{ us: string; jobId?: string; deduped?: boolean; error?: string }>;
  error?: string;
}

export function scanPipelineSolutions(id?: string): Promise<PipelineScanResult> {
  return api('POST', '/api/pipeline/scan', id ? { id } : {});
}

export function applyDocAnalyze(base: string, repos: Array<{ url: string; branch?: string | null; name?: string | null; targetDir?: string | null; enabled?: boolean }>, slots?: Record<string, string>): Promise<InitStartResult> {
  return api('POST', '/api/pipeline/doc-analyze/apply', { base, repos, slots: slots || {} });
}

export interface PlanUploadResult {
  ok?: boolean;
  id?: string;
  us?: string;
  dir?: string;
  solutionDir?: string;
  codeDir?: string;
  verifyDir?: string;
  dts?: string;
  error?: string;
  message?: string;
}

export async function uploadPlanZip(id: string, us: string, file: Blob): Promise<PlanUploadResult> {
  const q = new URLSearchParams();
  if (id) q.set('id', id);
  if (us) q.set('us', us);
  const fname = String((file as any)?.name || '').trim();
  if (fname) q.set('filename', fname);
  const res = await fetch(`/api/pipeline/upload-plan?${q.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  return res.json().catch(() => ({}));
}

export interface CommitPlanResult {
  ok?: boolean;
  branch?: string;
  commit?: string;
  mergeUrl?: string;
  merge?: { ok?: boolean; url?: string; error?: string; message?: string } | null;
  error?: string;
  message?: string;
}

export function commitPlan(input: { id?: string; us: string; branchUser?: string; base?: string }): Promise<CommitPlanResult> {
  return api('POST', '/api/pipeline/commit-plan', input);
}

export interface StartPlanTaskResult {
  ok?: boolean;
  id?: string;
  us?: string;
  taskId?: string;
  jobId?: string;
  workflowDir?: string;
  scheduled?: boolean;
  timerAt?: number;
  error?: string;
  message?: string;
}

export function startPlanTask(input: {
  id?: string; us: string; dts?: string; branchUser?: string; scheduledAt?: string;
}): Promise<StartPlanTaskResult> {
  return api('POST', '/api/pipeline/start-plan-task', input);
}

export interface RemoteServerInfo {
  id: string; name: string; host: string; port: number;
  pipelines: { id: string; name: string }[]; activeId?: string; ready?: boolean; error?: string;
}
export function listRemoteServers(): Promise<{ servers: RemoteServerInfo[] }> {
  return api('GET', '/api/pipeline/remote/servers');
}
export function getRemoteEmbed(serverId: string): Promise<{ url: string; token: string; server?: { id: string; name: string; host: string; port: number } }> {
  return api('GET', `/api/pipeline/remote/embed?server=${encodeURIComponent(serverId)}`);
}

export function getDocAnalyzeStatus(opts: { jobId?: string; base?: string; mode?: 'detect' | 'apply' | 'audit' | 'audit-write' }): Promise<DocAnalyzeStatusResult> {
  const q = new URLSearchParams();
  if (opts.jobId) q.set('jobId', opts.jobId);
  else if (opts.base) {
    q.set('base', opts.base);
    if (opts.mode) q.set('mode', opts.mode);
  }
  return api('GET', `/api/pipeline/doc-analyze/status?${q.toString()}`);
}
