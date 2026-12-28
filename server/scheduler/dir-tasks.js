import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDir } from './manifest.js';
import { listSkills } from '../skills-install.js';
import { safeName, readWorkflowMeta, readWorkflowsDir, resolveLangRoot } from '../workflow-store.js';
import { localWorkflowDirs } from '../workflow-local.js';
import { parseEvery, parseDaily, parseWeekly, parseMonthly } from '../workflow-timer.js';
import { parseTitleMarkers } from './trace-id.js';
import { parseRetention, retentionMarker, defaultRetentionMs, normalizeRetentionMs } from './retention.js';
import { computeNextRun } from './schedule.js';
import { getLocale, tLang } from '../i18n.js';
import { writeWorkflowDirHintFile } from '../workflow-guard.js';

export const DESCRIPTION_FILE = '\u63cf\u8ff0.md';
export const README_FILE = 'README.md';
const MANIFEST_FILE = 'void_manifest.json';
const WORKFLOW_META_FILE = '.workflow.json';
export const PROJECT_SKILL_ROOTS = ['.opencode/skills', '.opencode/skill', '.claude/skills', '.void/skills', 'skills'];
const UNIT_CODE = { second: 's', minute: 'm', hour: 'h', day: 'd' };
const DAY_CODE = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TIMER_FALLBACK_SCHEDULE = { mode: 'interval', interval: { every: 365, unit: 'day' } };

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function timerMarkerOf(label) {
  const markers = [...String(label || '').matchAll(/\u3010([^\u3011]+)\u3011/g)].map((m) => m[1].trim());
  for (const m of markers) {
    if (/^Timer\s*[:\uff1a]\s*.+$/i.test(m)) return `\u3010${m}\u3011`;
  }
  return '';
}

export function parseFolderSchedule(folderName) {
  const label = String(folderName || '');
  const retentionMs = parseRetention(label);
  const timerAt = parseTitleMarkers(label).timerAt;
  if (timerAt != null) {
    return {
      kind: 'timer',
      marker: timerMarkerOf(label),
      timerAt,
      schedule: null,
      retentionMs,
    };
  }
  const every = parseEvery(label);
  if (every) {
    return {
      kind: 'recurring',
      marker: `\u3010Every\uff1a${every.every}${UNIT_CODE[every.unit]}\u3011`,
      schedule: { mode: 'interval', interval: { every: every.every, unit: every.unit } },
      retentionMs,
    };
  }
  const weekly = parseWeekly(label);
  if (weekly) {
    return {
      kind: 'recurring',
      marker: `\u3010Weekly\uff1a${weekly.weekdays[0]}-${String(weekly.at).replace(':', '：')}\u3011`,
      schedule: { mode: 'daily', daily: { at: weekly.at, weekdays: weekly.weekdays } },
      retentionMs,
    };
  }
  const monthly = parseMonthly(label);
  if (monthly) {
    return {
      kind: 'recurring',
      marker: `\u3010Monthly\uff1a${monthly.day}-${String(monthly.at).replace(':', '：')}\u3011`,
      schedule: { mode: 'daily', daily: { at: monthly.at, weekdays: [] } },
      retentionMs,
    };
  }
  const daily = parseDaily(label);
  if (daily) {
    return {
      kind: 'recurring',
      marker: `\u3010Daily\uff1a${String(daily.at).replace(':', '：')}\u3011`,
      schedule: { mode: 'daily', daily: { at: daily.at, weekdays: [] } },
      retentionMs,
    };
  }
  return null;
}

function normAgentName(v) {
  return String(v || '').trim().replace(/[【】\s]/g, '');
}

function folderAgentOf(folder) {
  return normAgentName(readWorkflowMeta(folder).agent);
}

export function scheduleMarker(schedule) {
  if (!schedule || typeof schedule !== 'object') return '';
  if (schedule.mode === 'interval') {
    const every = Number(schedule.interval && schedule.interval.every);
    const unit = String((schedule.interval && schedule.interval.unit) || '');
    if (!(every > 0) || unit !== 'second') return '';
    return `\u3010Every\uff1a${every}s\u3011`;
  }
  if (schedule.mode === 'daily') {
    const at = String((schedule.daily && schedule.daily.at) || '');
    if (!/^\d{2}:\d{2}$/.test(at)) return '';
    const weekdays = Array.isArray(schedule.daily.weekdays) ? schedule.daily.weekdays : [];
    if (weekdays.length === 1 && Number(weekdays[0]) >= 1 && Number(weekdays[0]) <= 7) {
      return `\u3010Weekly\uff1a${Number(weekdays[0])}-${at.replace(':', '：')}\u3011`;
    }
    return `\u3010Daily\uff1a${at.replace(':', '：')}\u3011`;
  }
  return '';
}

const WORKFLOW_ROOT_RELS = ['.opencode/workflows', '.void/workflows'];

function normSlash(p) {
  return path.resolve(String(p || '')).replace(/\\/g, '/');
}

// 用户可能直接选了 skill 或 workflow 子目录；向上推断出项目根目录与聚焦的 skill/workflow。
export function inferProjectRoot(dir) {
  const input = String(dir || '');
  if (!isDir(input)) return { root: input, inferred: false, focusSkill: '' };
  const abs = path.resolve(input);
  const norm = normSlash(abs);
  const lower = norm.toLowerCase();
  const candidates = [];
  for (const rel of PROJECT_SKILL_ROOTS) candidates.push({ kind: 'skill', rel });
  for (const rel of WORKFLOW_ROOT_RELS) candidates.push({ kind: 'workflow', rel });
  let best = null;
  for (const { kind, rel } of candidates) {
    const key = `/${rel.toLowerCase()}/`;
    let idx = lower.indexOf(key);
    while (idx >= 0) {
      const project = norm.slice(0, idx);
      const rest = norm.slice(idx + key.length);
      if (project && rest) {
        const rootAbs = path.resolve(project);
        if (isDir(rootAbs) && (!best || idx < best.idx)) {
          best = kind === 'skill'
            ? { idx, root: rootAbs, inferred: true, focusSkill: `${rel}/${rest}` }
            : { idx, root: rootAbs, inferred: true, focusSkill: '', focusWorkflowDir: abs };
        }
      }
      idx = lower.indexOf(key, idx + 1);
    }
  }
  if (best) return { root: best.root, inferred: best.inferred, focusSkill: best.focusSkill || '', ...(best.focusWorkflowDir ? { focusWorkflowDir: best.focusWorkflowDir } : {}) };
  if (fs.existsSync(path.join(abs, 'SKILL.md'))) return { root: abs, inferred: false, focusSkill: '.' };
  return { root: abs, inferred: false, focusSkill: '' };
}

export function scanProjectSkills(dir) {
  const selected = String(dir || '');
  if (!isDir(selected)) return [];
  const ctx = inferProjectRoot(selected);
  const root = ctx.root;
  const out = [];
  const seen = new Set();
  for (const relRoot of PROJECT_SKILL_ROOTS) {
    const absRoot = path.join(root, ...relRoot.split('/'));
    if (!isDir(absRoot)) continue;
    for (const s of listSkills(absRoot)) {
      const relId = String(s.id || s.name || '').replace(/\\/g, '/');
      if (!relId) continue;
      const relPath = `${relRoot}/${relId}`;
      if (seen.has(relPath)) continue;
      seen.add(relPath);
      out.push({
        id: relPath, name: s.name || relId, group: s.group || '', path: relPath,
        absPath: path.join(absRoot, ...relId.split('/')),
      });
    }
  }
  if (ctx.focusSkill === '.' || ctx.focusSkill) {
    const selfPath = ctx.focusSkill === '.' ? path.basename(root) : ctx.focusSkill;
    const absSkill = ctx.focusSkill === '.' ? root : path.join(root, ...ctx.focusSkill.split('/'));
    if (fs.existsSync(path.join(absSkill, 'SKILL.md')) && !seen.has(selfPath)) {
      out.push({ id: selfPath, name: path.basename(absSkill), group: '', path: selfPath, absPath: absSkill });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function scanProjectWorkflows(dir, { language = '' } = {}) {
  const selected = String(dir || '');
  if (!isDir(selected)) return [];
  const ctx = inferProjectRoot(selected);
  const root = ctx.root;
  const requested = language || getLocale();
  const out = [];
  const seen = new Set();
  for (const base of localWorkflowDirs(root)) {
    if (!isDir(base)) continue;
    const langRoot = resolveLangRoot(base, requested);
    for (const wf of readWorkflowsDir(base, null, { language: requested })) {
      const wfDir = path.join(langRoot, wf.id);
      if (!isDir(wfDir)) continue;
      const key = process.platform === 'win32' ? wfDir.toLowerCase() : wfDir;
      if (seen.has(key)) continue;
      const steps = [];
      for (const st of wf.stages || []) {
        const count = Array.isArray(st.prompts) ? st.prompts.length : 0;
        for (let i = 0; i < count; i += 1) {
          if (!String(st.prompts[i] || '').trim()) continue;
          steps.push({ file: st.id, label: st.label || st.id });
        }
      }
      if (!steps.length) continue;
      seen.add(key);
      out.push({
        id: wf.id,
        name: wf.label || wf.id,
        dir: wfDir,
        path: path.relative(root, wfDir).replace(/\\/g, '/'),
        steps,
      });
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
  return out;
}

function resolveSkillFile(skill, root) {
  if (!skill || typeof skill !== 'object') return '';
  if (skill.skillFile) return String(skill.skillFile);
  const rel = String(skill.path || skill.id || '').trim();
  const base = skill.absPath
    ? String(skill.absPath)
    : (rel ? (path.isAbsolute(rel) ? rel : path.join(root, ...rel.replace(/\\/g, '/').split('/'))) : '');
  if (!base) return '';
  const candidate = path.join(base, 'SKILL.md');
  return fs.existsSync(candidate) ? candidate : base;
}

export function buildDescription({ name, skills = [], workflow = null, language = '', root = '' } = {}) {
  const lang = language || getLocale();
  const lines = [
    `# ${tLang(lang, 'sched.dir_task.desc_title', { name: String(name || '') })}`,
    '',
  ];
  const list = Array.isArray(skills) ? skills : [];
  const wfSteps = workflow && Array.isArray(workflow.steps) ? workflow.steps : [];
  if (list.length) {
    lines.push(tLang(lang, 'sched.dir_task.desc_skill_intro'), '');
    for (const s of list) {
      if (typeof s === 'string') { lines.push(`- ${s}`); continue; }
      const p = String(resolveSkillFile(s, root) || String(s.path || s.id || s.name || '').trim()).replace(/\\/g, '/');
      const title = String(s.name || '').trim();
      if (!p) continue;
      lines.push(title && title !== p ? `- ${title}: ${p}` : `- ${p}`);
    }
    lines.push('');
  }
  if (wfSteps.length) {
    lines.push(tLang(lang, 'sched.dir_task.desc_workflow_intro', { n: wfSteps.length }), '');
    for (const st of wfSteps) {
      lines.push(`- ${tLang(lang, 'sched.dir_task.desc_workflow_step', { file: String(st.file || ''), label: String(st.label || '') })}`);
    }
    lines.push('');
  }
  if (!list.length && !wfSteps.length) {
    lines.push(tLang(lang, 'sched.dir_task.desc_intro'), '', tLang(lang, 'sched.dir_task.desc_none'));
    lines.push('');
  }
  return lines.join('\n');
}

export function dirTaskIdentity(folder) {
  const abs = path.resolve(String(folder || ''));
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 16);
  return { id: `dirt_${hash.slice(0, 12)}`, uniqueKey: `dirtimer:${hash}` };
}

export function scanTaskDirs(dir, { now = Date.now() } = {}) {
  const root = String(dir || '');
  if (!isDir(root)) return [];
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const parsed = parseFolderSchedule(e.name);
    if (!parsed) continue;
    const folder = path.join(root, e.name);
    const descriptionFile = path.join(folder, DESCRIPTION_FILE);
    let ok = false;
    try { ok = fs.statSync(descriptionFile).isFile(); } catch { ok = false; }
    if (!ok) continue;
    out.push({
      folder,
      folderName: e.name,
      label: e.name,
      kind: parsed.kind,
      marker: parsed.marker,
      timerAt: parsed.kind === 'timer' ? parsed.timerAt : null,
      schedule: parsed.kind === 'timer' ? null : parsed.schedule,
      retentionMs: parsed.retentionMs || null,
      expired: parsed.kind === 'timer' ? parsed.timerAt <= now : false,
      agent: folderAgentOf(folder),
      descriptionFile,
    });
  }
  return out.sort((a, b) => a.folderName.localeCompare(b.folderName));
}

function readManifest(folder) {
  try {
    const raw = fs.readFileSync(path.join(folder, MANIFEST_FILE), 'utf8');
    const o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : {};
  } catch { return {}; }
}

function resolveRunCwd(folder, manifest) {
  const parent = path.dirname(folder);
  const raw = typeof manifest.runCwd === 'string' ? manifest.runCwd.trim() : '';
  if (raw) {
    const abs = path.isAbsolute(raw) ? raw : path.resolve(folder, raw);
    if (isDir(abs)) return abs;
  }
  return isDir(parent) ? parent : folder;
}

export function loadDirTasks({ dir, folders = null, store, language = '', meta = {}, now = Date.now() } = {}) {
  const scan = scanTaskDirs(dir, { now });
  const wanted = Array.isArray(folders) ? new Set(folders.map((x) => String(x))) : null;
  const items = wanted ? scan.filter((x) => wanted.has(x.folderName)) : scan;
  let created = 0;
  let updated = 0;
  const tasks = [];
  for (const item of items) {
    let prompt = '';
    try { prompt = fs.readFileSync(item.descriptionFile, 'utf8'); } catch { prompt = ''; }
    const manifest = readManifest(item.folder);
    const identity = dirTaskIdentity(item.folder);
    const taskName = (typeof manifest.name === 'string' && manifest.name.trim()) ? manifest.name.trim() : item.folderName;
    const lang = language || (typeof manifest.language === 'string' ? manifest.language : '') || '';
    const runCwd = resolveRunCwd(item.folder, manifest);
    const isTimer = item.kind === 'timer';
    const schedule = isTimer ? TIMER_FALLBACK_SCHEDULE : item.schedule;
    const retentionMs = normalizeRetentionMs(item.retentionMs) || null;
    const agent = item.agent || '';
    const rawWfDir = String((manifest.ai && manifest.ai.workflowDir) || manifest.workflowDir || '').trim();
    const wfDir = rawWfDir ? (path.isAbsolute(rawWfDir) ? rawWfDir : path.resolve(item.folder, rawWfDir)) : '';
    if (wfDir) writeWorkflowDirHintFile(wfDir, runCwd, lang);
    const baseInput = {
      name: taskName,
      enabled: true,
      once: isTimer,
      retentionMs,
      type: 'ai',
      ...(lang ? { language: lang } : {}),
      cwd: item.folder,
      runCwd,
      filePath: item.descriptionFile,
      ...(wfDir ? { workflowDir: wfDir } : {}),
      ai: {
        source: 'prompt', prompt, promptFile: item.descriptionFile,
        ...(wfDir ? { workflowDir: wfDir } : {}),
        ...(agent ? { agent } : {}),
      },
      schedule,
      uniqueKey: identity.uniqueKey,
      groupName: 'default',
    };
    const all = typeof store.listTasks === 'function' ? store.listTasks() : [];
    const existing = (typeof store.getTask === 'function' ? store.getTask(identity.id) : null)
      || all.find((t) => t && t.uniqueKey === identity.uniqueKey)
      || null;
    let taskId = existing ? existing.id : identity.id;
    if (!existing) {
      const input = { ...baseInput, ...(isTimer ? { timerAt: item.timerAt } : {}) };
      let r = null;
      if (typeof store.ensureTask === 'function') r = store.ensureTask(identity.id, input);
      else r = store.createTask(input, meta);
      if (r && !r.error) { created += 1; if (r.task && r.task.id) taskId = r.task.id; }
    } else {
      const completedTimer = isTimer && existing.once && Number(existing.completedAt) > 0;
      if (!completedTimer) {
        const desiredTimerAt = isTimer
          ? (existing.once && existing.timerAt == null ? null : item.timerAt)
          : null;
        const input = {
          ...baseInput,
          once: isTimer,
          timerAt: desiredTimerAt,
        };
        const changed = existing.name !== input.name || existing.type !== 'ai'
          || !!existing.once !== isTimer
          || existing.cwd !== input.cwd || existing.runCwd !== input.runCwd
          || existing.filePath !== input.filePath
          || !sameJson(existing.ai, input.ai) || !sameJson(existing.schedule, input.schedule)
          || existing.uniqueKey !== input.uniqueKey
          || (existing.language || '') !== (input.language || '')
          || (Number(existing.retentionMs) || 0) !== (Number(retentionMs) || 0)
          || (Number(existing.timerAt) || 0) !== (Number(desiredTimerAt) || 0);
        if (changed && typeof store.updateTask === 'function') {
          const patch = {
            name: input.name, type: 'ai', once: isTimer,
            retentionMs,
            cwd: input.cwd, runCwd: input.runCwd,
            filePath: input.filePath, workflowDir: input.workflowDir || null, ai: input.ai, schedule: input.schedule,
            uniqueKey: input.uniqueKey, language: input.language || null,
            timerAt: desiredTimerAt,
          };
          const ur = store.updateTask(existing.id, patch, meta);
          if (ur && !ur.error) updated += 1;
        }
      }
    }
    tasks.push({
      id: taskId, name: taskName, folder: item.folder,
      schedule, marker: item.marker, kind: item.kind,
      retentionMs,
      timerAt: isTimer ? item.timerAt : null,
    });
  }
  return {
    dir: path.resolve(String(dir || '')),
    found: items.length,
    created,
    updated,
    tasks,
    changed: created + updated > 0,
  };
}

const TASK_DIRS_FILE = 'task-dirs.json';

export function taskDirsFileOf(store) {
  return path.join(store.dir, TASK_DIRS_FILE);
}

function normalizeTaskDirEntry(raw) {
  if (typeof raw === 'string') {
    const dir = raw.trim();
    return dir ? { dir, folders: [] } : null;
  }
  if (!raw || typeof raw !== 'object' || typeof raw.dir !== 'string') return null;
  const dir = raw.dir.trim();
  if (!dir) return null;
  const seen = new Set();
  const folders = [];
  if (Array.isArray(raw.folders)) {
    for (const x of raw.folders) {
      const name = String(x || '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      folders.push(name);
    }
  }
  return { dir, folders };
}

export function readTaskDirs(store) {
  try {
    const raw = fs.readFileSync(taskDirsFileOf(store), 'utf8');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(normalizeTaskDirEntry).filter(Boolean);
  } catch { return []; }
}

function writeTaskDirs(store, list) {
  const file = taskDirsFileOf(store);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function dirKey(p) {
  const abs = path.resolve(String(p || ''));
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

export function addTaskDir({ dir, folders, store, language = '', meta = {}, now = Date.now() } = {}) {
  const root = String(dir || '').trim();
  if (!isDir(root)) return { error: 'bad-dir' };
  const abs = path.resolve(root);
  const list = readTaskDirs(store);
  const key = dirKey(abs);
  const idx = list.findIndex((x) => dirKey(x.dir) === key);
  const existed = idx >= 0;
  const selectedFolders = Array.isArray(folders)
    ? [...new Set(folders.map((x) => String(x || '').trim()).filter(Boolean))]
    : (existed ? list[idx].folders.slice() : []);
  if (existed) list[idx] = { dir: abs, folders: selectedFolders };
  else list.push({ dir: abs, folders: selectedFolders });
  writeTaskDirs(store, list);
  const r = loadDirTasks({ dir: abs, folders: selectedFolders, store, language, meta, now });
  return { ...r, dir: abs, added: !existed, folders: selectedFolders, taskDirs: list };
}

export function loadSavedTaskDirs({ store, language = '', meta = {}, now = Date.now() } = {}) {
  const list = readTaskDirs(store);
  let found = 0;
  let created = 0;
  let updated = 0;
  for (const entry of list) {
    if (!entry.folders.length) continue;
    if (!isDir(entry.dir)) continue;
    const r = loadDirTasks({ dir: entry.dir, folders: entry.folders, store, language, meta, now });
    found += r.found;
    created += r.created;
    updated += r.updated;
  }
  return { dirs: list.length, found, created, updated, changed: created + updated > 0 };
}

function formatRunAt(ts) {
  const d = new Date(Number(ts));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export function createDirTask({ dir, name, skills = [], workflow = null, workflowDir = '', schedule, retentionMs = null, agent = '', language = '', store, meta = {}, now = Date.now() } = {}) {
  const root = String(dir || '');
  if (!isDir(root)) return { error: 'bad-dir' };
  const displayName = String(name || '').trim();
  if (!displayName) return { error: 'name-required' };
  const marker = scheduleMarker(schedule);
  if (!marker) return { error: 'bad-schedule' };
  const retention = normalizeRetentionMs(retentionMs) || parseRetention(displayName) || defaultRetentionMs(schedule);
  const cleanMarker = retentionMarker(retention);
  const rawWfDir = String((workflow && workflow.dir) || workflowDir || '').trim();
  const wfDir = rawWfDir ? path.resolve(rawWfDir) : '';
  if (wfDir && !isDir(wfDir)) return { error: 'bad-dir' };
  const agentName = normAgentName(agent);
  const lang = language || getLocale();
  if (wfDir) writeWorkflowDirHintFile(wfDir, path.resolve(root), lang);
  const parent = path.dirname(path.resolve(root));
  const base = safeName(displayName, 'task').slice(0, 60);
  const nextRunAt = computeNextRun(schedule, now);
  const runAtMarker = Number.isFinite(nextRunAt) ? `【RunAt：${formatRunAt(nextRunAt)}】` : '';
  const folder = path.join(parent, `${base}${marker}${cleanMarker}${runAtMarker}`);
  if (fs.existsSync(folder)) return { error: 'folder-exists' };
  const descriptionFile = path.join(folder, DESCRIPTION_FILE);
  const readmeFile = path.join(folder, README_FILE);
  const workflowMeta = wfDir
    ? { ...(workflow || {}), dir: wfDir, steps: Array.isArray(workflow && workflow.steps) ? workflow.steps : [] }
    : null;
  const prompt = buildDescription({ name: displayName, skills, workflow: workflowMeta, language: lang, root: path.resolve(root) });
  const identity = dirTaskIdentity(folder);
  fs.mkdirSync(folder, { recursive: true });
  try {
    fs.writeFileSync(descriptionFile, prompt, 'utf8');
    fs.writeFileSync(readmeFile, `${tLang(lang, 'sched.dir_task.readme')}\n`, 'utf8');
    if (agentName) fs.writeFileSync(path.join(folder, WORKFLOW_META_FILE), JSON.stringify({ agent: agentName }, null, 2) + '\n', 'utf8');
    const input = {
      name: displayName,
      enabled: true,
      once: false,
      retentionMs: retention,
      type: 'ai',
      ...(language ? { language } : {}),
      cwd: folder,
      runCwd: path.resolve(root),
      filePath: descriptionFile,
      ...(wfDir ? { workflowDir: wfDir } : {}),
      ai: {
        source: 'prompt', prompt, promptFile: descriptionFile,
        ...(wfDir ? { workflowDir: wfDir } : {}),
        ...(agentName ? { agent: agentName } : {}),
      },
      schedule,
      uniqueKey: identity.uniqueKey,
      groupName: 'default',
    };
    const r = store.createTask(input, meta);
    if (r.error) {
      try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* ignore */ }
      return { error: r.error };
    }
    return { task: r.task, folder, parentDir: path.dirname(folder), descriptionFile, marker, retentionMs: retention, cleanupMarker: cleanMarker, agent: agentName, workflowDir: wfDir || undefined };
  } catch (e) {
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* ignore */ }
    return { error: 'create-failed', message: String((e && e.message) || e) };
  }
}
