import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TEMPLATE = path.join(__dirname, '..', 'config', 'doc-agents', 'AGENTS.md');

export const DOCS_AGENTS_MARKER = '<!-- devflow:docs-agents -->';
export const LAYOUT_START_MARKER = '<!-- devflow:doc-layout:start -->';
export const LAYOUT_END_MARKER = '<!-- devflow:doc-layout:end -->';

const SLOT_LABELS = {
  knowledge: '知识库',
  solution: '方案仓',
  verify: '开发自验证',
  workflow: '工作流',
  experience: '经验库',
  skills: 'skills',
  rules: 'rules',
  code: '代码仓根',
};

function relInside(base, target) {
  const p = String(target || '').trim();
  if (!p) return '';
  const abs = path.resolve(base, p);
  const rel = path.relative(path.resolve(base), abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return rel.split(path.sep).join('/');
}

export function buildLayoutSection(base, slots = {}, repos = []) {
  const lines = [LAYOUT_START_MARKER, '## 文档仓目录布局与代码仓（由 DevFlow 自动维护）', ''];
  for (const slot of ['knowledge', 'solution', 'verify', 'workflow', 'experience', 'skills', 'rules', 'code']) {
    const rel = relInside(base, slots?.[slot]);
    const label = SLOT_LABELS[slot] || slot;
    lines.push(`- ${label}：${rel ? '`' + rel + '`' : '`<文档仓外目录>`'}`);
  }
  const list = Array.isArray(repos) ? repos.filter((r) => r && !['failed', 'skipped'].includes(r.action)) : [];
  if (list.length) {
    lines.push('- 代码仓：');
    for (const r of list) {
      const rel = relInside(base, r.path || r.targetDir);
      if (!rel) continue;
      const branch = String(r.branch || '').trim();
      lines.push(`  - \`${rel}\`（分支：${branch ? '`' + branch + '`' : '默认分支'}）`);
    }
  }
  lines.push(LAYOUT_END_MARKER);
  return lines.join('\n');
}

// 在 <base>/AGENTS.md 维护受管目录布局标记块：只重写块内内容、保留块外原文；
// 块内仅使用相对 base 的相对路径，禁止写入绝对地址。
export function ensureLayoutSection(base, slots = {}, repos = []) {
  const root = String(base || '').trim();
  if (!root) return { ok: false, error: 'no-root' };
  const file = path.join(root, 'AGENTS.md');
  const section = buildLayoutSection(root, slots, repos);
  try {
    let cur = '';
    if (fs.existsSync(file)) cur = fs.readFileSync(file, 'utf8');
    else fs.mkdirSync(root, { recursive: true });
    const s = cur.indexOf(LAYOUT_START_MARKER);
    const e = cur.indexOf(LAYOUT_END_MARKER);
    let next;
    if (s >= 0 && e > s) {
      next = cur.slice(0, s) + section + cur.slice(e + LAYOUT_END_MARKER.length);
    } else {
      next = cur ? `${cur.replace(/\s+$/, '')}\n\n${section}\n` : `${section}\n`;
    }
    if (next === cur) return { ok: true, path: file, action: 'exists' };
    fs.writeFileSync(file, next, 'utf8');
    return { ok: true, path: file, action: 'updated' };
  } catch (e) {
    return { ok: false, path: file, error: (e && e.code) || 'write-failed', message: (e && e.message) || String(e) };
  }
}

// 方案规范正文放在 config/doc-agents/AGENTS.md（随绿色包发布），避免把中文内容写进服务端代码。
export function buildDocsAgentsSection({ templateFile = DEFAULT_TEMPLATE } = {}) {
  return fs.readFileSync(templateFile, 'utf8');
}

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 从任意目录推断文档仓根目录：命中 <root>/(docs|doc|document|documents)/... 时取其上一级；否则原样返回。
export function docsRepoRootOf(input) {
  const list = typeof input === 'string' ? [input] : Object.values(input || {});
  for (const v of list) {
    const s = String(v || '').trim();
    if (!s) continue;
    const m = s.match(/^(.*?)[\\/](?:docs?|documents?)(?:[\\/]|$)/i);
    if (m && m[1]) return m[1];
  }
  return typeof input === 'string' ? String(input || '').trim() : '';
}

// 在文档仓根目录写入方案规范（系统提示）。已存在同名段落时跳过；已有 AGENTS.md 时把规范
// **前置**到最前面（加载 AGENTS.md 时最先读到），不覆盖原有内容。
export function ensureDocsAgents(docsRoot) {
  const root = String(docsRoot || '').trim();
  if (!root) return { ok: false, error: 'no-root' };
  const file = path.join(root, 'AGENTS.md');
  const section = buildDocsAgentsSection().trimEnd();
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(file, `${section}\n`, 'utf8');
      return { ok: true, path: file, action: 'created' };
    }
    const cur = fs.readFileSync(file, 'utf8');
    if (cur.includes(DOCS_AGENTS_MARKER)) return { ok: true, path: file, action: 'exists' };
    // 系统提示放到最前面：保证加载 AGENTS.md 时先于其它内容生效。
    fs.writeFileSync(file, `${section}\n\n${cur}`, 'utf8');
    return { ok: true, path: file, action: 'prepended' };
  } catch (e) {
    return { ok: false, path: file, error: (e && e.code) || 'write-failed', message: (e && e.message) || String(e) };
  }
}

export { inside };
