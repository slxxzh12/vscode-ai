export interface DocScrollState {
  previewTop: number;
  editorTop: number;
}

const store = new Map<string, DocScrollState>();

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function readScrollState(key: string): DocScrollState {
  const hit = store.get(key);
  return hit ? { ...hit } : { previewTop: 0, editorTop: 0 };
}

export function saveScrollState(key: string, patch: Partial<DocScrollState>): void {
  if (!key) return;
  const cur = readScrollState(key);
  const next: DocScrollState = {
    previewTop: patch.previewTop == null ? cur.previewTop : num(patch.previewTop),
    editorTop: patch.editorTop == null ? cur.editorTop : num(patch.editorTop),
  };
  store.set(key, next);
}

export function clearScrollState(key: string): void {
  store.delete(key);
}

export function clearAllScrollStates(): void {
  store.clear();
}
