// 记住每个 DocSource（按 kind + scopeId）上次使用的视图模式：
// 切换页签（DocViewer 因 key 变化重建）时，若原来是「分栏」则继续保持分栏，不自动收拢。
export type DocViewMode = 'preview' | 'code' | 'visual' | 'curl' | 'table' | 'split';

const byScope = new Map<string, DocViewMode>();

export function scopeKeyOf(source: { kind?: string; scopeId?: string } | null | undefined): string {
  return `${source?.kind || ''}:${source?.scopeId || ''}`;
}

export function getRememberedMode(key: string): DocViewMode | null {
  return key ? (byScope.get(key) || null) : null;
}

export function rememberMode(key: string, mode: DocViewMode): void {
  if (key) byScope.set(key, mode);
}
