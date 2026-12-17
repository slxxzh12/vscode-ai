import fs from 'node:fs';
import path from 'node:path';

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function collectRefs(text) {
  const out = [];
  const seen = new Set();
  const re = /[A-Za-z0-9._\-/\\]+\.md\b/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    let ref = m[0].replace(/[.,;:]+$/, '').replace(/#.*$/, '').trim();
    if (!ref) continue;
    if (!seen.has(ref)) { seen.add(ref); out.push(ref); }
  }
  return out;
}

function isSafeRel(ref) {
  const s = String(ref || '').trim();
  if (!s) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return false;
  if (path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\')) return false;
  const parts = s.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return false;
  if (parts.some((p) => p === '..')) return false;
  return /\.md$/i.test(parts[parts.length - 1]);
}

// 读取 <codeDir>/AGENTS.md，把其中引用的存在 .md 文件复制到 rulesDir（保留相对路径，同名覆盖）。
// 仅接受仓库内相对 .md 路径；越界、绝对路径、URL、目录、符号链接一律跳过。
export function syncAgentsRules(codeDir, rulesDir) {
  const repoRoot = String(codeDir || '').trim();
  const rulesRoot = String(rulesDir || '').trim();
  const out = { ok: true, copied: 0, skipped: 0, copiedFiles: [], skippedFiles: [] };
  if (!repoRoot || !rulesRoot) return { ...out, ok: false, error: 'bad-args' };
  let rootReal;
  try { rootReal = fs.realpathSync(repoRoot); } catch { return { ...out, ok: false, error: 'bad-code-dir' }; }
  const agentsFile = path.join(rootReal, 'AGENTS.md');
  let text;
  try {
    const lst = fs.lstatSync(agentsFile);
    if (!lst.isFile()) return out;
    text = fs.readFileSync(agentsFile, 'utf8');
  } catch {
    return out;
  }
  const refs = collectRefs(text);
  if (!refs.length) return out;
  const rulesRootAbs = path.resolve(rulesRoot);
  try { fs.mkdirSync(rulesRootAbs, { recursive: true }); } catch (e) {
    return { ...out, ok: false, error: (e && e.code) || 'mkdir-failed' };
  }

  for (const ref of refs) {
    if (!isSafeRel(ref)) {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'unsafe-ref' });
      continue;
    }
    const src = path.resolve(rootReal, ref);
    const rel = path.relative(rootReal, src);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'outside-repo' });
      continue;
    }
    let lst;
    try { lst = fs.lstatSync(src); } catch {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'missing' });
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'not-regular-file' });
      continue;
    }
    let real;
    try { real = fs.realpathSync(src); } catch {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'realpath-failed' });
      continue;
    }
    if (!inside(rootReal, real)) {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'outside-repo' });
      continue;
    }
    const dest = path.resolve(rulesRootAbs, rel);
    if (!inside(rulesRootAbs, dest)) {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: 'outside-rules' });
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(real, dest);
      out.copied += 1;
      out.copiedFiles.push(rel.split(path.sep).join('/'));
    } catch (e) {
      out.skipped += 1;
      out.skippedFiles.push({ ref, reason: (e && e.code) || 'copy-failed' });
    }
  }
  return out;
}
