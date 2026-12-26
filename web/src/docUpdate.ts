export type DocSlot = 'code' | 'knowledge' | 'solution' | 'verify' | 'workflow' | 'experience' | 'skills' | 'rules';

// 实际参与拉取/勾选的 8 个目录；文档仓根目录 base 仅用于推导，不在此列。
export const DOC_SLOTS: DocSlot[] = ['code', 'knowledge', 'solution', 'verify', 'workflow', 'experience', 'skills', 'rules'];

export interface DocSlotState { path: string; selected: boolean }

export type DocState = Record<DocSlot, DocSlotState> & { base: DocSlotState };

// 展示分组：文档仓（知识库/方案/流程/经验）、代码仓、.opencode（skills/rules）、开发自验证（单独章节）。
export const DOC_GROUPS: Array<{ key: 'docs' | 'code' | 'opencode' | 'verify'; slots: DocSlot[] }> = [
  { key: 'docs', slots: ['knowledge', 'solution', 'workflow', 'experience'] },
  { key: 'code', slots: ['code'] },
  { key: 'opencode', slots: ['skills', 'rules'] },
  { key: 'verify', slots: ['verify'] },
];

// base 为文档仓根目录；code 默认留空，等待默认检测或 README 拉取回填。
export function createDocState(baseRoot = ''): DocState {
  return {
    base: { path: String(baseRoot || ''), selected: true },
    code: { path: '', selected: true },
    knowledge: { path: '', selected: false },
    solution: { path: '', selected: false },
    verify: { path: '', selected: false },
    workflow: { path: '', selected: false },
    experience: { path: '', selected: false },
    skills: { path: '', selected: false },
    rules: { path: '', selected: false },
  };
}

// 读取本机保存的目录与勾选状态；非法项回退为默认（base 预填项目根）。
// 旧数据无 base 时以旧 code 路径回填 base，code 保持旧值（兼容）。
export function normalizeDocState(raw: unknown, baseRoot = ''): DocState {
  const out = createDocState(baseRoot);
  const src = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!src) return out;
  for (const slot of DOC_SLOTS) {
    const v = src[slot];
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.path === 'string') out[slot].path = o.path;
      if (typeof o.selected === 'boolean') out[slot].selected = o.selected;
    }
  }
  const base = src.base;
  if (base && typeof base === 'object') {
    const o = base as Record<string, unknown>;
    if (typeof o.path === 'string') out.base.path = o.path;
    if (typeof o.selected === 'boolean') out.base.selected = o.selected;
  } else if (out.code.path) {
    out.base.path = out.code.path;
    out.base.selected = out.code.selected;
  }
  return out;
}

// 提交给后端更新的目录：只取 7 个实际目录中勾选且有路径的项，去重保序（不含 base）。
export function selectedDocDirs(state: DocState): string[] {
  const out: string[] = [];
  for (const slot of DOC_SLOTS) {
    const p = String(state[slot]?.path || '').trim();
    if (state[slot]?.selected && p && !out.includes(p)) out.push(p);
  }
  return out;
}
