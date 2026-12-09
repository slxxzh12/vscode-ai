import fs from 'node:fs';
import path from 'node:path';

const CANDIDATES = {
  knowledge: ['docs/knowledge'],
  solution: ['docs/version'],
  workflow: ['docs/learn', 'docs/workflows', '.opencode/workflows', '.void/workflows', 'workflow'],
  experience: ['docs/memory'],
  skills: ['.opencode/skills', '.opencode/skill', '.claude/skills', '.void/skills', 'skills'],
  rules: ['.opencode/rules', '.opencode/rule', '.claude/rules', '.void/rules', 'docs/rules'],
};

const FALLBACK = {
  knowledge: 'docs/knowledge',
  solution: 'docs/version',
  workflow: 'docs/learn',
  experience: 'docs/memory',
  skills: '.opencode/skills',
  rules: '.opencode/rules',
};

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

// root = 文档仓根目录（base）。代码仓默认在 <root>/code，知识库在 <root>/docs/*，
// skills/rules 默认在 <root>/.opencode/*。返回 paths 含 base 与 7 个实际目录。
export function detectDocDefaults(root, { create = false } = {}) {
  const base = path.resolve(String(root || ''));
  if (!isDir(base)) return { error: 'bad-root' };
  const codeTarget = path.join(base, 'code');
  const paths = { base, code: codeTarget };
  const detected = { code: isDir(codeTarget) ? 'code' : '' };
  const created = [];
  const failed = [];

  if (create && !isDir(codeTarget)) {
    try {
      fs.mkdirSync(codeTarget, { recursive: true });
      created.push(codeTarget);
    } catch (e) {
      failed.push({ slot: 'code', path: codeTarget, error: (e && e.code) || 'create_failed' });
    }
  }

  for (const [slot, candidates] of Object.entries(CANDIDATES)) {
    const hit = candidates.find((rel) => isDir(path.join(base, rel))) || '';
    const rel = hit || FALLBACK[slot];
    const target = path.join(base, rel);
    paths[slot] = target;
    detected[slot] = hit;
    if (create && !isDir(target)) {
      try {
        fs.mkdirSync(target, { recursive: true });
        created.push(target);
      } catch (e) {
        failed.push({ slot, path: target, error: (e && e.code) || 'create_failed' });
      }
    }
  }
  return { root: base, paths, detected, created, failed };
}
