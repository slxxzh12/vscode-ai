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

export interface PipelineConfig { autoDev: boolean; autoMerge: boolean; watch?: boolean; reviewMonitor?: boolean; baseBranch?: string; gitProvider?: string; detectStartDate?: string; gateCheck?: boolean }

// 手动提交一个编码提示词：创建一次性 AI 任务并立即加入任务队列执行；cwd 冲突时回退无 cwd 重试。
export async function submitCodingPrompt(input: { prompt: string; name?: string; cwd?: string | null }): Promise<{ task?: any; job?: any; jobId?: string; error?: string }> {
  const prompt = String(input.prompt || '').trim();
  if (!prompt) throw new Error('prompt-required');
  const short = prompt.replace(/\s+/g, ' ').trim();
  const rawName = String(input.name || '').trim();
  const name = rawName || (short.length > 24 ? `${short.slice(0, 24)}…` : short);
  const base = {
    name,
    type: 'ai',
    ai: { source: 'prompt', prompt },
    enabled: false,
    once: true,
    schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
  };
  let created;
  try {
    created = await api('POST', '/api/scheduler/tasks', { ...base, cwd: input.cwd || null });
  } catch (e: any) {
    if (!String(e?.message || e).includes('dir-taken')) throw e;
    created = await api('POST', '/api/scheduler/tasks', { ...base, cwd: null });
  }
  const task = created?.task;
  if (!task?.id) return { task };
  try {
    const r = await api('POST', `/api/scheduler/tasks/${encodeURIComponent(task.id)}/run`);
    return { task, job: r?.job || null, jobId: r?.job?.jobId || '' };
  } catch (e: any) {
    return { task, error: String(e?.message || e) };
  }
}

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

export interface ReviewMonitorStatus {
  running: boolean;
  pending: number;
  lastScanAt: number;
  error?: string;
  config?: PipelineConfig;
}

export function loadReviewMonitor(id?: string): Promise<ReviewMonitorStatus> {
  const qs = id ? `?id=${encodeURIComponent(id)}` : '';
  return api('GET', `/api/pipeline/review-monitor${qs}`);
}

export function saveReviewMonitor(enabled: boolean, id?: string): Promise<ReviewMonitorStatus> {
  return api('POST', '/api/pipeline/review-monitor', { enabled, ...(id ? { id } : {}) });
}

export function triggerReviewScan(id?: string, force = true): Promise<{ ok?: boolean; scheduled?: number; pending?: number; skipped?: boolean; reason?: string; error?: string }> {
  return api('POST', '/api/pipeline/review-scan', { ...(id ? { id } : {}), force });
}

export interface ReviewFixResult {
  ok?: boolean;
  kind?: 'review' | 'conflict' | string;
  taskId?: string;
  jobId?: string;
  error?: string;
  message?: string;
}

export function startReviewFix(input: { id?: string; us: string; comments?: string }): Promise<ReviewFixResult> {
  return api('POST', '/api/pipeline/review-fix', {
    ...(input.id ? { id: input.id } : {}),
    us: input.us,
    comments: input.comments || '',
  });
}

export interface PlanZipUploadResult {
  ok?: boolean; id?: string; solutionDir?: string; codeDir?: string; us?: string; dir?: string; dts?: string; error?: string; message?: string;
}

export async function uploadPlanZip(input: { file: File; id?: string; us: string; dts?: string }): Promise<PlanZipUploadResult> {
  const q = new URLSearchParams();
  if (input.id) q.set('id', input.id);
  if (input.us) q.set('us', input.us);
  if (input.dts) q.set('dts', input.dts);
  const res = await fetch(`/api/pipeline/upload-plan?${q.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: input.file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(data.error || data.message || `HTTP ${res.status}`));
  return data;
}

export interface PlanTaskStartResult { ok?: boolean; id?: string; us?: string; taskId?: string; jobId?: string; error?: string; message?: string }

export function startPlanTask(input: { id?: string; us: string; dts?: string }): Promise<PlanTaskStartResult> {
  return api('POST', '/api/pipeline/start-plan-task', { ...input });
}

export interface PipelineUsItem {
  status: string; attempts: number; lastJobId: string | null; branch: string | null; commit: string | null;
  error: string | null; lastRunAt: number | null; prUrl: string | null; mergeStatus: string | null;
  docAuthor?: string | null;
  reviewHandledIds?: string[];
  conflictHandledSha?: string | null;
  reviewConflict?: boolean;
  reviewFixJobId?: string | null;
  reviewFixKind?: string | null;
  reviewFixAt?: number | null;
  reviewError?: string | null;
  reviewCheckedAt?: number | null;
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
  agentSessionId?: string;
  agentId?: string;
}

export interface DocAnalyzeStatusResult {
  jobId?: string;
  taskId?: string | null;
  status?: number;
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

export function getDocAnalyzeStatus(opts: { jobId?: string; base?: string }): Promise<DocAnalyzeStatusResult> {
  const q = new URLSearchParams();
  if (opts.jobId) q.set('jobId', opts.jobId);
  else if (opts.base) q.set('base', opts.base);
  return api('GET', `/api/pipeline/doc-analyze/status?${q.toString()}`);
}
