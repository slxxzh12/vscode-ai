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

// 用户误选文档目录本身（.../docs、.../document 等）时，自动提升到其上一级作为文档仓根目录。
export function normalizeDocRoot(input: string): string {
  const s = String(input || '').trim();
  if (!s) return '';
  const trimmed = s.replace(/[\\/]+$/, '');
  if (!trimmed) return s;
  const m = trimmed.match(/^(.*[\\/])(?:docs?|documents?)$/i);
  if (!m) return trimmed;
  const parent = m[1].replace(/[\\/]+$/, '');
  if (!parent) return m[1];
  if (/^[A-Za-z]:$/.test(parent)) return parent + (trimmed.includes('\\') ? '\\' : '/');
  return parent;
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
    verify: joinRoot(root, 'docs/verify'),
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
