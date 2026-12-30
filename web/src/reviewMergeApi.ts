export interface ReviewMergeChecks {
  comments: boolean;
  conflict: boolean;
  review: boolean;
}

export interface ReviewMergeRule {
  id: string;
  name?: string;
  repoDir: string;
  branch: string;
  enabled: boolean;
  pollSec: number;
  checks: ReviewMergeChecks;
  reviewAgent: string;
  fixAgent: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface ReviewMergeRecord {
  at: number;
  kind: 'review' | 'conflict' | 'comment' | string;
  mrKey?: string;
  number?: string;
  title?: string;
  url?: string;
  state?: string;
  taskId?: string;
  jobId?: string;
  error?: string;
}

export interface ReviewMergeRuleView extends ReviewMergeRule {
  remote?: { provider: string; host: string; owner: string; repo: string; repoPath: string } | null;
  remoteError?: string;
  state?: { lastScanAt: number; lastError: string; records: ReviewMergeRecord[] };
}

export interface AgentOption {
  id: string;
  name?: string;
  cmd?: string;
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data as T;
}

export async function listReviewMergeRules(): Promise<ReviewMergeRuleView[]> {
  const r = await api<{ rules?: ReviewMergeRuleView[] }>('GET', '/api/review-merge/rules');
  return Array.isArray(r.rules) ? r.rules : [];
}

export async function saveReviewMergeRule(input: Partial<ReviewMergeRule>): Promise<ReviewMergeRuleView> {
  const r = await api<{ rule?: ReviewMergeRuleView; error?: string }>('POST', '/api/review-merge/rules', input);
  if (!r.rule) throw new Error(r.error || 'save-failed');
  return r.rule;
}

export async function removeReviewMergeRule(id: string): Promise<void> {
  await api('POST', '/api/review-merge/rules/remove', { id });
}

export async function scanReviewMerge(id?: string): Promise<{ ok?: boolean; results?: unknown[] }> {
  return api('POST', '/api/review-merge/scan', id ? { id } : {});
}

export async function loadAgentOptions(): Promise<{ defaultId: string; agents: AgentOption[] }> {
  try {
    const r = await api<{ default?: string; agents?: AgentOption[] }>('GET', '/api/agents');
    const agents = Array.isArray(r.agents) ? r.agents.filter((a) => a && a.id) : [];
    return { defaultId: String(r.default || ''), agents };
  } catch {
    return { defaultId: '', agents: [] };
  }
}
