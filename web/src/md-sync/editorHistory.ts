export interface SavedEditorHistory {
  doc: string;
  selection?: unknown;
  history?: unknown;
}

const mem = new Map<string, SavedEditorHistory>();
const PREFIX = 'devflow-editor-history:';
const MAX_STORED_CHARS = 2 * 1024 * 1024;

function storage(): Storage | null {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null; } catch { return null; }
}

function normalize(raw: unknown): SavedEditorHistory | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Partial<SavedEditorHistory>;
  if (typeof o.doc !== 'string') return null;
  return { doc: o.doc, ...(o.selection !== undefined ? { selection: o.selection } : {}), ...(o.history !== undefined ? { history: o.history } : {}) };
}

export function saveEditorHistory(key: string, state: SavedEditorHistory): void {
  if (!key || !state || typeof state.doc !== 'string') return;
  const value = normalize(state);
  if (!value) return;
  mem.set(key, value);
  const st = storage();
  if (!st) return;
  try {
    const text = JSON.stringify(value);
    if (text.length > MAX_STORED_CHARS) { st.removeItem(PREFIX + key); return; }
    st.setItem(PREFIX + key, text);
  } catch { /* 存储超限时仅保留内存态 */ }
}

export function readEditorHistory(key: string): SavedEditorHistory | null {
  if (!key) return null;
  const hit = mem.get(key);
  if (hit) return hit;
  const st = storage();
  if (!st) return null;
  try {
    const raw = st.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = normalize(JSON.parse(raw));
    if (parsed) mem.set(key, parsed);
    return parsed;
  } catch { return null; }
}

export function clearEditorHistory(key: string): void {
  mem.delete(key);
  const st = storage();
  if (!st) return;
  try { st.removeItem(PREFIX + key); } catch { /* ignore */ }
}

export function clearAllEditorHistories(): void {
  mem.clear();
  const st = storage();
  if (!st) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < st.length; i++) {
      const k = st.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) st.removeItem(k);
  } catch { /* ignore */ }
}
