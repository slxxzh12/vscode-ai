import fs from 'node:fs';
import path from 'node:path';

// 文档目录可能的目录名（大小写不敏感）；找不到时回退到默认 docs。
export const DOCS_DIR_NAMES = ['docs', 'doc', 'document', 'documents'];
const DOCS_FALLBACK = 'docs';

// 误选成文档目录本身（.../docs、.../document 等）时，自动提升到其上一级作为文档仓根目录。
export function normalizeDocRoot(input) {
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

const WORKFLOW_EXTRA = ['.opencode/workflows', '.void/workflows', 'workflow'];
const SKILLS_CANDIDATES = ['.opencode/skills', '.opencode/skill', '.claude/skills', '.void/skills', 'skills'];
const RULES_EXTRA = ['.opencode/rules', '.opencode/rule', '.claude/rules', '.void/rules'];

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

// 在 root 下探测文档目录名：优先 docs，其次 doc/document/documents（大小写不敏感）；
// 命中返回其真实名字，找不到返回默认 'docs'。
export function detectDocsDir(root) {
  const base = String(root || '').trim();
  if (!base) return DOCS_FALLBACK;
  let entries = [];
  try { entries = fs.readdirSync(base); } catch { return DOCS_FALLBACK; }
  const dirs = entries.filter((name) => isDir(path.join(base, name)));
  for (const wanted of DOCS_DIR_NAMES) {
    const hit = dirs.find((name) => name.toLowerCase() === wanted);
    if (hit) return hit;
  }
  return DOCS_FALLBACK;
}

// root = 文档仓根目录（base）。代码仓默认在 <root>/code，知识库在 <root>/<docsDir>/*，
// skills/rules 默认在 <root>/.opencode/*。docsDir 为命中的文档目录名（docs/doc/document/documents）。
// 返回 paths 含 base 与 7 个实际目录。
export function detectDocDefaults(root, { create = false } = {}) {
  const base = path.resolve(normalizeDocRoot(root));
  if (!isDir(base)) return { error: 'bad-root' };
  const docsDir = detectDocsDir(base);
  const inDocs = (rel) => `${docsDir}/${rel}`;

  const candidates = {
    knowledge: [inDocs('knowledge')],
    solution: [inDocs('version')],
    verify: [inDocs('verify')],
    workflow: [inDocs('learn'), inDocs('workflows'), ...WORKFLOW_EXTRA],
    experience: [inDocs('memory')],
    skills: SKILLS_CANDIDATES,
    rules: [...RULES_EXTRA, inDocs('rules')],
  };
  const fallback = {
    knowledge: inDocs('knowledge'),
    solution: inDocs('version'),
    verify: inDocs('verify'),
    workflow: inDocs('learn'),
    experience: inDocs('memory'),
    skills: '.opencode/skills',
    rules: '.opencode/rules',
  };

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

  for (const [slot, list] of Object.entries(candidates)) {
    const hit = list.find((rel) => isDir(path.join(base, rel))) || '';
    const rel = hit || fallback[slot];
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
  return { root: base, docsDir, paths, detected, created, failed };
}
