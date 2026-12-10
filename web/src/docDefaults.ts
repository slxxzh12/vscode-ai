import type { DocSlot } from './docUpdate';

export interface DocDefaultsResult {
  root?: string;
  docsDir?: string;
  paths: Record<DocSlot, string> & { base?: string };
  detected?: Partial<Record<DocSlot | 'code' | 'base', string>>;
  created?: string[];
  failed?: Array<{ slot: DocSlot; path: string; error: string }>;
  error?: string;
}

export function joinRoot(root: string, rel: string): string {
  const base = String(root || '').replace(/[\\/]+$/, '');
  const sep = base.includes('\\') ? '\\' : '/';
  return `${base}${sep}${rel.replace(/[\\/]+/g, sep)}`;
}

export function defaultDocPaths(root: string): Record<DocSlot, string> {
  return {
    code: joinRoot(root, 'code'),
    knowledge: joinRoot(root, 'docs/knowledge'),
    solution: joinRoot(root, 'docs/version'),
    workflow: joinRoot(root, 'docs/learn'),
    experience: joinRoot(root, 'docs/memory'),
    skills: joinRoot(root, '.opencode/skills'),
    rules: joinRoot(root, '.opencode/rules'),
  };
}

export async function detectDocDefaults(root: string, { create = false } = {}): Promise<DocDefaultsResult> {
  const q = `root=${encodeURIComponent(root)}${create ? '&create=1' : ''}`;
  const res = await fetch(`/api/pipeline/defaults?${q}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || res.statusText);
  return data;
}
