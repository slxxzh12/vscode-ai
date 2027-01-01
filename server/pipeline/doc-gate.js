import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// 固定必需 skill 集合（工作流默认）；方案可通过 pregate.json 的 requiredSkills 追加。
export const DEFAULT_REQUIRED_SKILLS = ['brainstorming', 'plan-ceo-review', 'plan-eng-review'];

// planHash 覆盖的文件（固定顺序），与历史 pre-push 钩子保持一致。
export const FILES = [
  '\u65b9\u6848\u8bbe\u8ba1.md',
  '\u9a8c\u6536\u6e05\u5355.md',
  'api.yaml',
  'db.sql',
  '\u5b89\u5168\u8bbe\u8ba1.md',
  'UI\u8bbe\u8ba1.md',
  'pipeline.json',
];

function stripCR(buf) {
  const out = Buffer.allocUnsafe(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] !== 13) out[n++] = buf[i];
  return out.subarray(0, n);
}

// 方案正文的 sha256：方案设计.md + 验收清单.md + 存在的分层文件（去 CR、固定顺序）。
// pregate.json 自身不在覆盖范围，写入/提交标记不改变 planHash。
export function hashDir(usDir) {
  const h = crypto.createHash('sha256');
  for (const name of FILES) {
    let buf;
    try {
      buf = fs.readFileSync(path.join(usDir, name));
    } catch {
      continue;
    }
    h.update(stripCR(buf));
  }
  return h.digest('hex');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function asStringList(v) {
  return Array.isArray(v)
    ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : [];
}

function uniq(list) {
  const seen = new Set();
  const out = [];
  for (const x of list) {
    if (seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out;
}

function appliedMap(marker) {
  const map = new Map();
  const arr = Array.isArray(marker?.appliedSkills) ? marker.appliedSkills : [];
  for (const e of arr) {
    if (!e || typeof e !== 'object') continue;
    const skill = typeof e.skill === 'string' ? e.skill.trim() : '';
    if (!skill || map.has(skill)) continue;
    map.set(skill, e);
  }
  return map;
}

// 计算必需/缺失/未通过的 skill。N/A 必须带非空 reason 才算通过（豁免）。
function checkSkills(marker, extraRequired = []) {
  const required = uniq([
    ...DEFAULT_REQUIRED_SKILLS,
    ...asStringList(marker?.requiredSkills),
    ...asStringList(extraRequired),
  ]);
  const map = appliedMap(marker);
  const missing = [];
  const notPassed = [];
  for (const skill of required) {
    const e = map.get(skill);
    if (!e) {
      missing.push(skill);
      continue;
    }
    const status = String(e.status || '').trim();
    const lower = status.toLowerCase();
    if (lower === 'pass') continue;
    if (lower === 'n/a' && String(e.reason || '').trim()) continue;
    notPassed.push(skill);
  }
  return { required, missing, notPassed };
}

const DB_INVOLVED_RE = /\u6570\u636e\u5e93|\u6570\u636e\u8868|\bSQL\b|DDL|\u5efa\u8868|\u8868\u7ed3\u6784|CREATE\s+TABLE|ALTER\s+TABLE|MySQL|PostgreSQL|SQLite|Oracle|\u4e3b\u952e|\u5916\u952e|\u8fc1\u79fb\u811a\u672c|db\.sql/i;
const API_INVOLVED_RE = /\u63a5\u53e3\u8bbe\u8ba1|\u63a5\u53e3\u6587\u6863|\u63a5\u53e3\u8bf4\u660e|\bAPI\b|OpenAPI|Swagger|\bREST(?:ful)?\b|\bHTTP\b|endpoint|\u8bf7\u6c42\u8def\u5f84|\u8bf7\u6c42\u65b9\u6cd5|\u63a5\u53e3\u5730\u5740|api\.ya?ml/i;

function pickDocFile(files, candidates, re) {
  for (const name of candidates) {
    if (files.includes(name)) return name;
  }
  return files.find((name) => re.test(name)) || '';
}

function hasAcceptanceItems(text) {
  return text.split(/\r?\n/).some((line) => {
    const s = line.trim();
    if (!s) return false;
    if (/^[-*]\s*\[[ xX]\]/.test(s)) return true;
    if (/^\|.*\|/.test(s) && !/^\|?\s*[-:|\s]+\s*\|?$/.test(s)) return true;
    if (/^\d+[.)、]\s+\S/.test(s)) return true;
    return false;
  });
}

// 校验标准 US 结构：方案设计.md + 验收清单.md（验收项非空）；涉及数据库时必须有 db.sql。
export function validateUsStructure(usDir) {
  const dir = String(usDir || '').trim();
  let files = [];
  try {
    files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  } catch { return { ok: false, reason: 'us_dir_missing' }; }
  const planDoc = pickDocFile(files, ['\u65b9\u6848\u8bbe\u8ba1.md', '02-\u65b9\u6848\u8bbe\u8ba1.md'], /\u65b9\u6848\u8bbe\u8ba1.*\.md$/i);
  if (!planDoc) return { ok: false, reason: 'plan_doc_missing' };
  const acceptanceDoc = pickDocFile(files, ['\u9a8c\u6536\u6e05\u5355.md', '04-\u9a8c\u6536\u6e05\u5355.md'], /\u9a8c\u6536\u6e05\u5355.*\.md$/i);
  if (!acceptanceDoc) return { ok: false, reason: 'acceptance_missing' };
  let planText = '';
  let acceptanceText = '';
  try { planText = fs.readFileSync(path.join(dir, planDoc), 'utf8'); } catch { /* ignore */ }
  try { acceptanceText = fs.readFileSync(path.join(dir, acceptanceDoc), 'utf8'); } catch { /* ignore */ }
  if (!acceptanceText.trim() || !hasAcceptanceItems(acceptanceText)) {
    return { ok: false, reason: 'acceptance_empty' };
  }
  const combinedText = `${planText}\n${acceptanceText}`;
  if (DB_INVOLVED_RE.test(combinedText)) {
    const dbFile = pickDocFile(files, ['db.sql'], /^db\.sql$/i);
    if (!dbFile) return { ok: false, reason: 'db_sql_missing' };
    let dbText = '';
    try { dbText = fs.readFileSync(path.join(dir, dbFile), 'utf8'); } catch { /* ignore */ }
    if (!dbText.trim()) return { ok: false, reason: 'db_sql_empty' };
  }
  if (API_INVOLVED_RE.test(combinedText)) {
    const apiFile = pickDocFile(files, ['api.yaml', 'api.yml'], /^api\.ya?ml$/i);
    if (!apiFile) return { ok: false, reason: 'api_yaml_missing' };
    let apiText = '';
    try { apiText = fs.readFileSync(path.join(dir, apiFile), 'utf8'); } catch { /* ignore */ }
    if (!apiText.trim()) return { ok: false, reason: 'api_yaml_empty' };
  }
  return { ok: true, reason: '', planDoc, acceptanceDoc };
}

// 读取 pregate.json；返回 { ok, reason, marker }。
export function readPregate(usDir) {
  const file = path.join(usDir, 'pregate.json');
  if (!fs.existsSync(file)) return { ok: false, reason: 'gate_missing', marker: null };
  const marker = readJson(file);
  if (!marker || typeof marker !== 'object') {
    return { ok: false, reason: 'gate_unparsable', marker: null };
  }
  return { ok: true, reason: '', marker };
}

// 完整校验：必需 skill 已应用 → openIssues 0 → status pass → planHash 匹配。
// 优先报 skill 问题（尤其「未按要求用 skill 检查」），便于失败报告定位。
export function validatePregate(usDir, { requiredSkills = [] } = {}) {
  const read = readPregate(usDir);
  if (!read.ok) return { ok: false, reason: read.reason, marker: read.marker };
  const marker = read.marker;
  const computed = hashDir(usDir);
  const stored = typeof marker.planHash === 'string' ? marker.planHash.trim().toLowerCase() : '';
  const skills = checkSkills(marker, requiredSkills);
  const details = {
    planHashExpected: stored || null,
    planHashComputed: computed,
    requiredSkills: skills.required,
    appliedSkills: Array.isArray(marker.appliedSkills) ? marker.appliedSkills : [],
  };
  if (skills.missing.length) {
    return { ok: false, reason: `gate_skills_missing:${skills.missing.join(',')}`, marker, details };
  }
  if (skills.notPassed.length) {
    return { ok: false, reason: `gate_skill_not_passed:${skills.notPassed.join(',')}`, marker, details };
  }
  if (Number(marker.openIssues) !== 0) {
    return { ok: false, reason: 'gate_open_issues', marker, details };
  }
  if (marker.status !== 'pass') {
    return { ok: false, reason: 'gate_status', marker, details };
  }
  if (!stored || stored !== computed) {
    return { ok: false, reason: 'gate_hash_mismatch', marker, details };
  }
  return { ok: true, reason: '', marker, details };
}

function two(n) {
  return String(n).padStart(2, '0');
}

function localStamp(d) {
  const dt = d instanceof Date ? d : new Date(d);
  return (
    dt.getFullYear() +
    '-' + two(dt.getMonth() + 1) +
    '-' + two(dt.getDate()) +
    'T' + two(dt.getHours()) +
    ':' + two(dt.getMinutes()) +
    ':' + two(dt.getSeconds())
  );
}

function normalizeApplied(v) {
  if (!v || typeof v !== 'object') return null;
  const out = { skill: String(v.skill || '').trim(), status: String(v.status || '').trim() };
  if (!out.skill) return null;
  if (v.at) out.at = String(v.at);
  if (v.evidence) out.evidence = String(v.evidence);
  if (v.note) out.note = String(v.note);
  if (v.reason) out.reason = String(v.reason);
  return out;
}

// 构造标记：缺必需 skill 或 openIssues 非 0 时 status 降级为 incomplete。
export function buildMarker(usDir, {
  requiredSkills = [], appliedSkills = [], stages = null, openIssues = 0, now = new Date(),
} = {}) {
  const required = uniq([...DEFAULT_REQUIRED_SKILLS, ...asStringList(requiredSkills)]);
  const applied = (Array.isArray(appliedSkills) ? appliedSkills : []).map(normalizeApplied).filter(Boolean);
  const issues = Number(openIssues) === 0 ? 0 : (Number(openIssues) || 1);
  const marker = {
    status: 'pass',
    reviewedAt: localStamp(now),
    requiredSkills: required,
    appliedSkills: applied,
    stages: stages && typeof stages === 'object' ? stages : { '\u9700\u6c42\u8bbe\u8ba1': 'pass', '\u9700\u6c42Review': 'pass' },
    openIssues: issues,
    planHash: hashDir(usDir),
    planDir: path.relative(process.cwd(), usDir).split(path.sep).join('/'),
  };
  const skills = checkSkills(marker, []);
  marker.status = skills.missing.length === 0 && skills.notPassed.length === 0 && issues === 0
    ? 'pass'
    : 'incomplete';
  return marker;
}

// 写 pregate.json；返回写入的标记。
export function writeMarker(usDir, input = {}) {
  const marker = buildMarker(usDir, input);
  fs.writeFileSync(path.join(usDir, 'pregate.json'), JSON.stringify(marker, null, 2) + '\n', 'utf8');
  return marker;
}
