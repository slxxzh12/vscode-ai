import { promptStepId } from '@devflow/shared/workflow-group';

export interface WorkflowJobRunState {
  workflowId: string;
  workflowPath?: string;
  status: string;
  total?: number;
  startIndex?: number;
  currentIndex?: number;
  completedThrough?: number;
  failedIndex?: number | null;
  error?: string | null;
}

export interface WorkflowStagesLike {
  stages?: { id: string; prompts?: string[] }[];
}

export function workflowPathParamMatches(
  paramSession: string,
  activeSessionId: string,
  agentSessionIds: Array<string | null | undefined> = [],
): boolean {
  const ws = String(paramSession || '').trim();
  if (!ws) return true;
  const active = String(activeSessionId || '').trim();
  if (!active) return true;
  if (ws === active) return true;
  return agentSessionIds.some((id) => String(id || '').trim() === ws);
}

export function workflowStepIds(wf: WorkflowStagesLike): string[] {
  const ids: string[] = [];
  for (const st of wf?.stages || []) {
    const prompts = Array.isArray(st.prompts) ? st.prompts : [];
    prompts.forEach((p, i) => {
      if (String(p ?? '').trim()) ids.push(promptStepId(st.id, i));
    });
  }
  return ids;
}

export function pickRestoredWorkflowId(
  workflows: { id: string; label?: string; temp?: boolean }[],
  opts: { runWorkflowId?: string; workflowPathBase?: string; currentId?: string } = {},
): string {
  const list = Array.isArray(workflows) ? workflows : [];
  const strip = (s: string) => String(s || '').replace(/^\d+_/, '');
  const runId = String(opts.runWorkflowId || '').trim();
  if (runId) {
    const hit = list.find((w) => w.id === runId || w.label === strip(runId));
    if (hit) return hit.id;
  }
  const base = String(opts.workflowPathBase || '').trim();
  if (base) {
    const hit = list.find((w) => w.id === base || w.label === strip(base));
    if (hit) return hit.id;
  }
  const cur = String(opts.currentId || '');
  const temps = list.filter((w) => w.temp);
  const curIsTemp = temps.some((w) => w.id === cur);
  if (temps.length && !curIsTemp) return temps[0].id;
  if (list.length && !list.some((w) => w.id === cur)) return list[0].id;
  return cur;
}

export function stepStatusMapFromJobState(wf: WorkflowStagesLike, state: WorkflowJobRunState | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!state) return out;
  const completedThrough = Number.isInteger(state.completedThrough) ? Number(state.completedThrough) : -1;
  const failedIndex = Number.isInteger(state.failedIndex) ? Number(state.failedIndex) : -1;
  const currentIndex = Number.isInteger(state.currentIndex) ? Number(state.currentIndex) : -1;
  workflowStepIds(wf).forEach((id, i) => {
    if (failedIndex >= 0 && i === failedIndex) { out.set(id, 'error'); return; }
    if (i <= completedThrough) { out.set(id, 'done'); return; }
    if (state.status === 'running' && i === currentIndex) out.set(id, 'running');
  });
  return out;
}
