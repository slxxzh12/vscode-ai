export interface JobPromptStep {
  index: number;
  stage: string;
  prompt: string;
}

export interface JobPromptDetail {
  jobId: string;
  taskId: string;
  taskName: string;
  type: string;
  source: string;
  prompt: string;
  context: string;
  steps: JobPromptStep[];
  details: Record<string, unknown>;
}

export async function fetchJobPrompt(jobId: string): Promise<JobPromptDetail | null> {
  const id = String(jobId || '').trim();
  if (!id) return null;
  try {
    const res = await fetch(`/api/scheduler/jobs/${encodeURIComponent(id)}/prompt`);
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === 'object' ? data as JobPromptDetail : null;
  } catch { return null; }
}
