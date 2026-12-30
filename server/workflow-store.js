import fs from 'node:fs';
import path from 'node:path';
import { parseWorkflowsXml, sortWorkflows } from '@devflow/shared/workflow-xml';
import { RENAMED_WORKFLOW_DIRS, REMOVED_WORKFLOW_DIRS, MOVED_DEFAULT_PROMPTS, canonicalWorkflowLabel } from './workflow-aliases.js';
import { validateWorkflows } from './devflow-config.js';
import { getLocale } from './i18n.js';
import { isOfficialDir, markOfficialDir } from './workflow-upgrade.js';

const PREFIX_RE = /^(\d+)_/;
const MD_EXT = '.md';
const WORKFLOW_META_FILE = '.workflow.json';

export function normLang(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (!s) return '';
  if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return 'zh-CN';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  return '';
}

function isLangDirName(name) {
  return !!normLang(name);
}

export function readWorkflowMeta(wfDir) {
  try {
    const raw = fs.readFileSync(path.join(wfDir, WORKFLOW_META_FILE), 'utf8');
    const o = JSON.parse(raw);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}

function writeWorkflowMeta(wfDir, meta) {
  const file = path.join(wfDir, WORKFLOW_META_FILE);
  const keys = Object.keys(meta || {}).filter((k) => meta[k] !== undefined && meta[k] !== null && meta[k] !== '');
  if (!keys.length) {
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    return;
  }
  try { fs.writeFileSync(file, JSON.stringify(meta, null, 2) + '\n', 'utf8'); } catch { /* ignore */ }
}

function resolveLangDir(wfDir, lang) {
  if (!lang) return '';
  const dirs = listDirs(wfDir);
  const exact = dirs.find((n) => normLang(n) === lang && n === lang)
    || dirs.find((n) => normLang(n) === lang);
  return exact ? path.join(wfDir, exact) : '';
}

function pickPromptDir(wfDir, effectiveLang) {
  const langDir = resolveLangDir(wfDir, effectiveLang);
  if (langDir && listMd(langDir).length) return langDir;
  if (listMd(wfDir).length) return wfDir;
  for (const lang of ['zh-CN', 'en']) {
    if (lang === effectiveLang) continue;
    const other = resolveLangDir(wfDir, lang);
    if (other && listMd(other).length) return other;
  }
  return wfDir;
}

function prefixOf(name) {
  const m = String(name || '').match(PREFIX_RE);
  return m ? Number(m[1]) : 0;
}
function prefixText(name) {
  const m = String(name || '').match(PREFIX_RE);
  return m ? m[1] : '';
}
function stripPrefix(name) {
  return String(name || '').replace(PREFIX_RE, '');
}

// 扁平结构（2 级：工作流目录/提示词.md）允许文件名带多段数字前缀（如 100_200_100_名称.md）
function stripAllPrefixes(name) {
  return String(name || '').replace(/^(?:\d+_)+/, '');
}
export function safeName(value, fallback = 'item') {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '_')
    .slice(0, 80);
  return cleaned || fallback;
}
function promptSlug(text) {
  const first = String(text || '').split(/\r?\n/).find((line) => line.trim()) || 'skill';
  return safeName(first.replace(/[#*`>\-[\]()]/g, ' ').replace(/\s+/g, ' ').trim(), 'skill').slice(0, 48);
}
function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => prefixOf(a) - prefixOf(b) || a.localeCompare(b));
  } catch { return []; }
}
// 顶层语言目录：<root>/zh-CN/<工作流>/... 与 <root>/en/<工作流>/...
// 若 root 下存在语言目录，按请求语言（缺省当前语言，再回退 zh-CN/en/首个）选中对应工作流根目录；否则沿用旧布局返回 root。
export function resolveLangRoot(dir, language = '') {
  if (!dir) return dir;
  const langs = listDirs(dir).filter(isLangDirName);
  if (!langs.length) return dir;
  const want = normLang(language) || normLang(getLocale()) || 'zh-CN';
  const pick = langs.find((n) => normLang(n) === want && n === want)
    || langs.find((n) => normLang(n) === want)
    || langs.find((n) => normLang(n) === 'zh-CN')
    || langs.find((n) => normLang(n) === 'en')
    || langs[0];
  return path.join(dir, pick);
}
function listMd(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(MD_EXT))
      .map((e) => e.name)
      .sort((a, b) => prefixOf(a) - prefixOf(b) || a.localeCompare(b));
  } catch { return []; }
}
function listFiles(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); } catch { return []; }
}
// 目录里是否直接放着 .md：用于区分「子工作流模板」（<工作流>/<子流>/*.md，保留不压平）
// 与旧 4 级「小组/阶段/*.md」（阶段目录也直接放 .md，但仍需压平）。
function hasDirectMd(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isFile() && e.name.toLowerCase().endsWith(MD_EXT));
  } catch { return false; }
}
function listXml(dir) {
  try { return fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.xml')); } catch { return []; }
}
function nextPrefix(names) {
  const max = names.reduce((m, n) => Math.max(m, prefixOf(n)), 0);
  return String(max + 100);
}
function uniqueName(base, used) {
  let name = base;
  let i = 2;
  while (used.has(name)) { name = `${base}_${i}`; i += 1; }
  used.add(name);
  return name;
}
function uniqueFileName(base, used) {
  const stem = base.toLowerCase().endsWith(MD_EXT) ? base.slice(0, -MD_EXT.length) : base;
  let name = `${stem}${MD_EXT}`;
  let i = 2;
  while (used.has(name)) { name = `${stem}_${i}${MD_EXT}`; i += 1; }
  used.add(name);
  return name;
}
function flatLabel(name) {
  return stripAllPrefixes(String(name || '').replace(/\.md$/i, '')) || 'prompt';
}
function prefixChainOf(name) {
  const m = String(name || '').match(/^(?:\d+_)+/);
  return m ? m[0].replace(/_+$/, '') : '';
}
function flatPrefixOfParts(parts) {
  return (parts || []).map(prefixChainOf).filter(Boolean).join('_');
}
function folderName(id, label, used) {
  const rawPrefix = prefixText(id);
  if (rawPrefix) {
    return uniqueName(`${rawPrefix}_${safeName(label || stripPrefix(id), 'workflow')}`, used);
  }
  return uniqueName(`${nextPrefix([...used])}_${safeName(label || id, 'workflow')}`, used);
}
function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

// 包内官方种子里的工作流名称集合（去掉数字前缀），用于给本地已有官方工作流补 void.done 标记。
function collectSeedOfficialLabels(seedRoot) {
  const labels = new Set();
  const top = listDirs(seedRoot);
  const addChildren = (dir) => {
    for (const name of listDirs(dir)) labels.add(stripPrefix(name));
  };
  const langDirs = top.filter(isLangDirName);
  if (langDirs.length) {
    for (const lang of langDirs) addChildren(path.join(seedRoot, lang));
    for (const name of top) {
      if (isLangDirName(name)) continue;
      const p = path.join(seedRoot, name);
      if (hasDirectMd(p)) labels.add(stripPrefix(name));
      else addChildren(p);
    }
  } else {
    for (const name of top) labels.add(stripPrefix(name));
  }
  return labels;
}

// 启动时给本地官方工作流目录补 void.done；用户自建（名称不在官方种子里）不加标记。
function markOfficialFromSeed(seedDir, localRoot) {
  if (!seedDir || !fs.existsSync(seedDir) || !fs.existsSync(localRoot)) return 0;
  const labels = collectSeedOfficialLabels(seedDir);
  if (!labels.size) return 0;
  const top = listDirs(seedDir);
  const containerNames = new Set([
    ...top.filter(isLangDirName),
    ...top.filter((name) => !isLangDirName(name) && !hasDirectMd(path.join(seedDir, name))),
  ]);
  let marked = 0;
  const visit = (dir, depth) => {
    for (const name of listDirs(dir)) {
      const p = path.join(dir, name);
      if (depth === 0 && containerNames.has(name)) { visit(p, depth + 1); continue; }
      if (!labels.has(stripPrefix(name))) continue;
      if (isOfficialDir(p)) continue;
      if (markOfficialDir(p)) marked += 1;
    }
  };
  visit(localRoot, 0);
  return marked;
}

// 工作流目录结构（2 级）：
//   <workflows>/100_工作流/200_提示词.md
// 工作流文件夹名（含数字前缀）就是 id，显示名称去掉前缀；同一层按数字前缀升序。
// 只读扫描，不做 seed / 迁移 / 写盘；同时兼容尚未迁移的旧多级目录。
// 用于当前项目目录下的 `.opencode/workflows/` 等外部只读来源。
function readWorkflowEntry(wfName, wfDir, requestedLang, logger = null) {
    const meta = readWorkflowMeta(wfDir);
    const normAdvance = (v) => {
      const s = String(v || '').trim().toLowerCase();
      return s === 'manual' || s === 'auto' ? s : '';
    };
    const stageAdvanceOf = (keys = []) => {
      const defaultAdvance = normAdvance(meta.advance);
      const map = meta.stages && typeof meta.stages === 'object' && !Array.isArray(meta.stages) ? meta.stages : null;
      if (!map) return defaultAdvance;
      for (const key of keys) {
        if (!key) continue;
        const raw = map[key];
        const adv = typeof raw === 'string' ? normAdvance(raw) : normAdvance(raw && typeof raw === 'object' ? raw.advance : '');
        if (adv) return adv;
      }
      return defaultAdvance;
    };
    const configuredLang = normLang(meta.language);
    const effectiveLang = configuredLang || requestedLang;
    const promptDir = pickPromptDir(wfDir, effectiveLang);
    const stages = [];
    // 2 级扁平结构：工作流目录（或语言子目录）下直接放 .md，每个文件视为一个阶段（group 为空）
    const stageFiles = Array.from(new Set([
      ...listFiles(promptDir),
      ...(promptDir !== wfDir ? listFiles(wfDir) : []),
    ]));
    for (const fileName of listMd(promptDir)) {
      if (/^000_参数配置\.md$/i.test(fileName)) continue;
      try {
        let text = fs.readFileSync(path.join(promptDir, fileName), 'utf8').replace(/\s+$/, '');
        if (!text.trim()) continue;
        const base = fileName.replace(/\.md$/i, '');
        // 随附脚本：同目录下与提示词同名（去扩展名相同）的非 .md 文件（如 N_xxx.js/.ps1/.sh）。
        // 把其绝对路径追加进提示词，Agent 可像 skill 脚本一样直接执行。
        const scripts = stageFiles.filter((f) => f !== fileName && !/\.md$/i.test(f) && f.replace(/\.[^.]+$/, '') === base);
        if (scripts.length) {
          const scriptDirs = promptDir === wfDir ? [promptDir] : [promptDir, wfDir];
          const paths = [];
          for (const s of scripts) {
            const abs = scriptDirs.map((d) => path.join(d, s)).find((p) => fs.existsSync(p));
            if (abs) paths.push(abs);
          }
          if (paths.length) {
            text += '\n\n> Bundled scripts (run as needed):\n' + paths.map((p) => `> - ${p}`).join('\n');
          }
        }
        const stage = {
          id: fileName,
          label: stripAllPrefixes(base),
          group: '',
          prompts: [text],
        };
        const adv = stageAdvanceOf([fileName, base, stage.label]);
        if (adv) stage.advance = adv;
        stages.push(stage);
      } catch (e) {
        logger?.warn?.(`workflow skill read failed: ${fileName}`, (e && e.message) || e);
      }
    }
    // 兼容旧的四级结构：工作流/小组/阶段/技能.md（语言子目录不是小组）
    for (const groupName of listDirs(wfDir)) {
      if (isLangDirName(groupName)) continue;
      const groupDir = path.join(wfDir, groupName);
      // 文件夹内直接放 .md（如 skill 文件夹下的 SKILL.md）：按文件名顺序作为步骤展示并执行
      if (hasDirectMd(groupDir)) {
        for (const fileName of listMd(groupDir)) {
          try {
            const text = fs.readFileSync(path.join(groupDir, fileName), 'utf8').replace(/\s+$/, '');
            if (!text.trim()) continue;
            const base = fileName.replace(/\.md$/i, '');
            const stage = {
              id: `${groupName}/${fileName}`,
              label: stripAllPrefixes(base),
              group: stripPrefix(groupName),
              prompts: [text],
            };
            const adv = stageAdvanceOf([`${groupName}/${fileName}`, fileName, base, stage.label]);
            if (adv) stage.advance = adv;
            stages.push(stage);
          } catch (e) {
            logger?.warn?.(`workflow skill read failed: ${fileName}`, (e && e.message) || e);
          }
        }
      }
      for (const stageName of listDirs(groupDir)) {
        const stageDir = path.join(groupDir, stageName);
        const prompts = [];
        for (const fileName of listMd(stageDir)) {
          try {
            const text = fs.readFileSync(path.join(stageDir, fileName), 'utf8').replace(/\s+$/, '');
            if (text.trim()) prompts.push(text);
          } catch (e) {
            logger?.warn?.(`workflow skill read failed: ${fileName}`, (e && e.message) || e);
          }
        }
        const stage = {
          id: `${groupName}/${stageName}`,
          label: stripPrefix(stageName),
          group: stripPrefix(groupName),
          prompts,
        };
        const adv = stageAdvanceOf([`${groupName}/${stageName}`, stageName, stage.label]);
        if (adv) stage.advance = adv;
        stages.push(stage);
      }
    }
    return {
      id: wfName,
      label: canonicalWorkflowLabel(stripPrefix(wfName)),
      priority: -prefixOf(wfName),
      dir: wfDir,
      ...(configuredLang ? { language: configuredLang } : {}),
      stages,
    };
}

// 读取单个工作流目录（目录本身直接包含提示词或语言子目录）。
export function readWorkflowFolder(wfDir, logger = null, options = {}) {
  const raw = String(wfDir || '').trim();
  if (!raw) return null;
  const abs = path.resolve(raw);
  try { if (!fs.statSync(abs).isDirectory()) return null; } catch { return null; }
  const requestedLang = normLang(options.language) || normLang(getLocale()) || 'zh-CN';
  return readWorkflowEntry(path.basename(abs), abs, requestedLang, logger);
}

export function readWorkflowsDir(dir, logger = null, options = {}) {
  const out = [];
  const requestedLang = normLang(options.language) || normLang(getLocale()) || 'zh-CN';
  const baseDir = resolveLangRoot(dir, requestedLang);
  const readOne = (wfName, wfDir) => readWorkflowEntry(wfName, wfDir, requestedLang, logger);
  const langNames = listDirs(baseDir);
  for (const wfName of langNames) out.push(readOne(wfName, path.join(baseDir, wfName)));
  // 顶层语言目录存在时，也补充同级（根目录）直接放置的工作流；同名以语言目录为准。
  if (baseDir !== dir) {
    const seenLabels = new Set(out.map((w) => String(w.label || w.id).trim()));
    const seenNames = new Set(langNames);
    for (const wfName of listDirs(dir)) {
      if (isLangDirName(wfName) || seenNames.has(wfName)) continue;
      const wf = readOne(wfName, path.join(dir, wfName));
      const key = String(wf.label || wf.id).trim();
      if (seenLabels.has(key)) continue;
      seenLabels.add(key);
      out.push(wf);
    }
  }
  return sortWorkflows(out);
}

export function createWorkflowStore({ dir, configFile = null, seedDir = null, seedStore = null, logger = console, seed = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  // 当前语言对应的工作流根目录（顶层语言目录存在时为其子目录，否则为 dir 本身）。
  const activeRoot = () => resolveLangRoot(dir, getLocale());

  // 默认工作流改名迁移：数据目录（含语言子目录）里残留的旧名默认工作流删除并补回新名默认内容。
  function migrateRenamedDefaults() {
    if (!seedDir || !fs.existsSync(seedDir)) return false;
    const seedLangDirs = new Map(listDirs(seedDir).filter(isLangDirName).map((n) => [n, path.join(seedDir, n)]));
    const roots = [
      { root: dir, lang: '' },
      ...listDirs(dir).filter(isLangDirName).map((n) => ({ root: path.join(dir, n), lang: n })),
    ];
    let changed = false;
    for (const { root, lang } of roots) {
      const seedRoot = lang
        ? (seedLangDirs.get(lang) || resolveLangRoot(seedDir, lang))
        : (seedLangDirs.size ? '' : resolveLangRoot(seedDir, getLocale()));
      for (const [oldName, newName] of Object.entries(RENAMED_WORKFLOW_DIRS)) {
        const oldDir = path.join(root, oldName);
        if (!fs.existsSync(oldDir)) continue;
        try { fs.rmSync(oldDir, { recursive: true, force: true }); changed = true; } catch { continue; }
        const newDir = path.join(root, newName);
        const seedWf = seedRoot ? path.join(seedRoot, newName) : '';
        if (seedWf && !fs.existsSync(newDir) && fs.existsSync(seedWf)) {
          try { copyTree(seedWf, newDir); } catch (e) {
            logger?.warn?.('workflow rename migrate copy failed', newName, (e && e.message) || e);
          }
        }
      }
      for (const removedName of REMOVED_WORKFLOW_DIRS) {
        const removedDir = path.join(root, removedName);
        if (!fs.existsSync(removedDir)) continue;
        try { fs.rmSync(removedDir, { recursive: true, force: true }); changed = true; } catch { /* ignore */ }
      }
      for (const { from, to } of MOVED_DEFAULT_PROMPTS) {
        const oldFile = path.join(root, from);
        if (fs.existsSync(oldFile)) {
          try { fs.rmSync(oldFile, { force: true }); changed = true; } catch { /* ignore */ }
        }
        const newFile = path.join(root, to);
        if (fs.existsSync(newFile)) continue;
        const parentWf = path.join(root, String(to).split(/[\\/]/)[0]);
        if (!fs.existsSync(parentWf)) continue;
        const seedFile = seedRoot ? path.join(seedRoot, to) : '';
        if (!seedFile || !fs.existsSync(seedFile)) continue;
        try {
          fs.mkdirSync(path.dirname(newFile), { recursive: true });
          fs.copyFileSync(seedFile, newFile);
          changed = true;
        } catch (e) {
          logger?.warn?.('workflow moved prompt migrate failed', to, (e && e.message) || e);
        }
      }
    }
    return changed;
  }

  // 从包内 .opencode/workflows 补齐默认工作流：同名工作流只解压一次（不覆盖、不重复），
  // 数据目录里没有的新工作流才复制进来。
  // 升级兼容：同名默认工作流若是旧的多级目录结构，先删除再复制新的 2 级结构。
  // 包内种子按语言分目录（zh-CN/en/...）存放时，逐语言目录比较，避免已有语言目录
  // 直接跳过导致后续新增的默认工作流（如 500_文档初始化）永远补不进数据目录。
  function seedOneRoot(seedRoot, localRoot, upgrade) {
    const existing = new Map(listDirs(localRoot).map((name) => [stripPrefix(name), name]));
    let copied = false;
    for (const name of listDirs(seedRoot)) {
      if (isLangDirName(name)) continue;
      const label = stripPrefix(name);
      const localName = existing.get(label);
      if (localName) {
        const localDir = path.join(localRoot, localName);
        // 官方默认工作流：启动时补 void.done 标记，便于升级时区分官方与用户工作流。
        markOfficialDir(localDir);
        // 只在升级时删除旧的多级默认工作流；之后保留用户编辑，不再覆盖。
        if (!upgrade) continue;
        if (listDirs(localDir).length === 0) continue;
        try {
          fs.rmSync(localDir, { recursive: true, force: true });
          copyTree(path.join(seedRoot, name), localDir);
          markOfficialDir(localDir);
          copied = true;
        } catch (e) {
          logger?.warn?.('workflow upgrade reseed failed', localName, (e && e.message) || e);
        }
        continue;
      }
      const to = path.join(localRoot, name);
      if (fs.existsSync(to)) { markOfficialDir(to); continue; }
      try {
        copyTree(path.join(seedRoot, name), to);
        markOfficialDir(to);
        existing.set(label, name);
        copied = true;
      } catch (e) {
        logger?.warn?.('workflow seed copy failed', name, (e && e.message) || e);
      }
    }
    return copied;
  }

  function seedFromDir() {
    if (!seedDir || !fs.existsSync(seedDir)) return false;
    const layoutFile = path.join(dir, '.layout');
    let layout = '';
    try { layout = fs.readFileSync(layoutFile, 'utf8').trim(); } catch { /* first run */ }
    const upgrade = layout !== '2';
    let copied = false;
    const seedTopDirs = listDirs(seedDir);
    const seedLangDirs = seedTopDirs.filter(isLangDirName);
    if (seedLangDirs.length) {
      for (const lang of seedLangDirs) {
        const localLang = path.join(dir, lang);
        try { fs.mkdirSync(localLang, { recursive: true }); } catch { continue; }
        if (seedOneRoot(path.join(seedDir, lang), localLang, upgrade)) copied = true;
      }
      // 语言目录之外的分组目录（如 workflows_timer/inner）：按目录内工作流逐项补齐
      for (const name of seedTopDirs) {
        if (isLangDirName(name)) continue;
        const seedEntry = path.join(seedDir, name);
        const localEntry = path.join(dir, name);
        if (hasDirectMd(seedEntry)) {
          if (!fs.existsSync(localEntry)) {
            try { copyTree(seedEntry, localEntry); markOfficialDir(localEntry); copied = true; } catch (e) {
              logger?.warn?.('workflow seed copy failed', name, (e && e.message) || e);
            }
          } else if (upgrade) {
            try { fs.rmSync(localEntry, { recursive: true, force: true }); copyTree(seedEntry, localEntry); markOfficialDir(localEntry); copied = true; } catch (e) {
              logger?.warn?.('workflow upgrade reseed failed', name, (e && e.message) || e);
            }
          } else {
            markOfficialDir(localEntry);
          }
        } else {
          try { fs.mkdirSync(localEntry, { recursive: true }); } catch { continue; }
          if (seedOneRoot(seedEntry, localEntry, upgrade)) copied = true;
        }
      }
    } else {
      copied = seedOneRoot(seedDir, dir, upgrade);
    }
    if (upgrade) {
      try { fs.writeFileSync(layoutFile, '2\n', 'utf8'); } catch { /* best-effort */ }
    }
    try { markOfficialFromSeed(seedDir, dir); } catch (e) {
      logger?.warn?.('workflow official mark failed', (e && e.message) || e);
    }
    return copied;
  }

  // 用包内默认目录覆盖指定的本地工作流（按去掉数字前缀后的名称匹配）。
  // 只覆盖该工作流，保留本地文件夹名/排序；其他工作流不受影响。
  function restoreFromSeed(workflowId) {
    if (!seedDir || !fs.existsSync(seedDir)) throw new Error('no-seed');
    const localRoot = activeRoot();
    const seedRoot = resolveLangRoot(seedDir, getLocale());
    const localName = listDirs(localRoot).find((name) => name === workflowId || stripPrefix(name) === stripPrefix(workflowId));
    if (!localName) throw new Error('not-found');
    const label = stripPrefix(localName);
    const seedName = listDirs(seedRoot).find((name) => stripPrefix(name) === label);
    if (!seedName) throw new Error('no-default');
    const from = path.join(seedRoot, seedName);
    const to = path.join(localRoot, localName);
    fs.rmSync(to, { recursive: true, force: true });
    copyTree(from, to);
    markOfficialDir(to);
    seedStore?.update?.(readAll());
    return { workflowId: localName, label };
  }

  // 用包内默认目录强制覆盖全部同名本地工作流，并补齐包内新增工作流；
  // 不在包内的本地额外工作流保留，避免误删用户自建内容。
  function overwriteAllFromSeed() {
    if (!seedDir || !fs.existsSync(seedDir)) throw new Error('no-seed');
    const localRoot = activeRoot();
    const seedRoot = resolveLangRoot(seedDir, getLocale());
    const localNames = listDirs(localRoot);
    const seedNames = listDirs(seedRoot);
    let overwritten = 0;
    let added = 0;
    for (const seedName of seedNames) {
      const label = stripPrefix(seedName);
      const localName = localNames.find((name) => stripPrefix(name) === label);
      if (localName) {
        const to = path.join(localRoot, localName);
        fs.rmSync(to, { recursive: true, force: true });
        copyTree(path.join(seedRoot, seedName), to);
        markOfficialDir(to);
        overwritten += 1;
      } else {
        const to = path.join(localRoot, seedName);
        if (!fs.existsSync(to)) {
          copyTree(path.join(seedRoot, seedName), to);
          markOfficialDir(to);
          added += 1;
        }
      }
    }
    seedStore?.update?.(readAll());
    return { overwritten, added };
  }

  // 旧的多级目录（工作流/小组/阶段/技能.md）统一压平为 2 级（工作流/提示词.md）。
  // 各级数字前缀拼到文件名上，例如 100_组/200_阶段/300_提示.md → 100_200_300_提示.md。
  function migrateOldLayout() {
    for (const wfName of listDirs(dir)) {
      const wfDir = path.join(dir, wfName);
      const walk = (current, relParts) => {
        let entries = [];
        try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          const abs = path.join(current, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === '.' || entry.name === '..') continue;
            // 直接子目录里直接放 .md 的视为「子工作流模板」(<工作流>/<子流>/*.md)，保留不压平。
            if (relParts.length === 0 && hasDirectMd(abs)) continue;
            walk(abs, [...relParts, entry.name]);
            continue;
          }
          if (!entry.isFile() || !entry.name.toLowerCase().endsWith(MD_EXT)) continue;
          if (!relParts.length) continue;
          const used = new Set(listMd(wfDir));
          const prefix = flatPrefixOfParts([...relParts, entry.name]) || nextPrefix([...used]);
          const base = `${prefix}_${safeName(flatLabel(entry.name), 'prompt')}${MD_EXT}`;
          const target = uniqueFileName(base, used);
          try {
            fs.renameSync(abs, path.join(wfDir, target));
          } catch (e) {
            logger?.warn?.(`workflow flatten failed: ${entry.name}`, (e && e.message) || e);
          }
        }
      };
      walk(wfDir, []);
      for (const groupName of listDirs(wfDir)) {
        if (hasDirectMd(path.join(wfDir, groupName))) continue;
        try { fs.rmSync(path.join(wfDir, groupName), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  }

  function readAll(options = {}) {
    return readWorkflowsDir(dir, logger, options);
  }

  // 写盘只保留 2 级：<工作流目录>/<语言?>/<数字前缀_提示词>.md。
  // 指定了工作流语言时提示词落语言子目录；默认语言继承时落根目录（兼容旧数据）。
  function writeAll(list) {
    const clean = validateWorkflows(list);
    const root = activeRoot();
    const existingWf = new Set(listDirs(root));
    const wantedWf = new Set();
    for (const wf of clean) {
      const wfName = folderName(wf.id, wf.label, wantedWf);
      const wfDir = path.join(root, wfName);
      fs.mkdirSync(wfDir, { recursive: true });
      const lang = normLang(wf.language);
      const promptDir = lang ? path.join(wfDir, lang) : wfDir;
      fs.mkdirSync(promptDir, { recursive: true });
      const usedFiles = new Set();
      let next = 100;
      for (const stage of wf.stages || []) {
        const rawId = String(stage.id || '');
        const last = rawId.split('/').pop() || '';
        const prompts = (stage.prompts || []).map((p) => String(p)).filter((p) => p.trim() !== '');
        prompts.forEach((prompt, index) => {
          const label = safeName(stage.label || flatLabel(last) || 'prompt', 'prompt');
          const suffix = prompts.length > 1 ? `_${index + 1}` : '';
          const fileName = uniqueFileName(`${next}_${label}${suffix}${MD_EXT}`, usedFiles);
          next += 100;
          fs.writeFileSync(path.join(promptDir, fileName), `${prompt.replace(/\s+$/, '')}\n`, 'utf8');
        });
      }
      for (const fileName of listMd(promptDir)) {
        if (!usedFiles.has(fileName)) {
          try { fs.rmSync(path.join(promptDir, fileName), { force: true }); } catch { /* ignore */ }
        }
      }
      if (lang) writeWorkflowMeta(wfDir, { ...readWorkflowMeta(wfDir), language: lang });
      else {
        const meta = readWorkflowMeta(wfDir);
        delete meta.language;
        writeWorkflowMeta(wfDir, meta);
      }
      // 2 级结构下工作流目录里不应再有子目录；旧目录内容已由 migrateOldLayout 压平。
      // 语言子目录与仍直接放 md 的子目录保留。
      for (const dirName of listDirs(wfDir)) {
        if (hasDirectMd(path.join(wfDir, dirName))) continue;
        try { fs.rmSync(path.join(wfDir, dirName), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    for (const oldWf of existingWf) {
      if (!wantedWf.has(oldWf)) {
        try { fs.rmSync(path.join(root, oldWf), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    for (const name of listXml(root)) {
      try { fs.rmSync(path.join(root, name), { force: true }); } catch { /* ignore */ }
    }
    seedStore?.update?.(clean);
    return readAll();
  }

  function absPath(rel) {
    const root = path.resolve(activeRoot());
    const abs = path.resolve(root, String(rel || ''));
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('bad-path');
    return abs;
  }

  function tree(workflowId = '') {
    const root = activeRoot();
    const all = listDirs(root);
    const names = workflowId ? all.filter((n) => n === workflowId) : all;
    return names.map((wfName) => {
      const wfDir = path.join(root, wfName);
      const flatFiles = listMd(wfDir).map((fileName) => ({
        name: fileName,
        type: 'file',
        path: `${wfName}/${fileName}`,
        abs: absPath(`${wfName}/${fileName}`),
      }));
      const groupDirs = listDirs(wfDir).map((groupName) => {
        const groupDir = path.join(wfDir, groupName);
        const children = hasDirectMd(groupDir)
          ? listMd(groupDir).map((fileName) => ({
            name: fileName,
            type: 'file',
            path: `${wfName}/${groupName}/${fileName}`,
            abs: absPath(`${wfName}/${groupName}/${fileName}`),
          }))
          : listDirs(groupDir).map((stageName) => ({
            name: stageName,
            type: 'dir',
            path: `${wfName}/${groupName}/${stageName}`,
            abs: absPath(`${wfName}/${groupName}/${stageName}`),
            children: listMd(path.join(groupDir, stageName)).map((fileName) => ({
              name: fileName,
              type: 'file',
              path: `${wfName}/${groupName}/${stageName}/${fileName}`,
              abs: absPath(`${wfName}/${groupName}/${stageName}/${fileName}`),
            })),
          }));
        return {
          name: groupName,
          type: 'dir',
          path: `${wfName}/${groupName}`,
          abs: absPath(`${wfName}/${groupName}`),
          children,
        };
      });
      return {
        name: wfName,
        type: 'dir',
        path: wfName,
        abs: absPath(wfName),
        children: [...flatFiles, ...groupDirs],
      };
    });
  }

  function readFile(rel) {
    const abs = absPath(rel);
    if (!abs.toLowerCase().endsWith(MD_EXT)) throw new Error('bad-file');
    return fs.readFileSync(abs, 'utf8');
  }

  function deleteFile(rel) {
    const abs = absPath(rel);
    if (!abs.toLowerCase().endsWith(MD_EXT)) throw new Error('bad-file');
    fs.rmSync(abs);
    seedStore?.update?.(readAll());
    return { path: rel };
  }

  // 2 级结构：workflowId 是工作流文件夹名，stageId 是工作流目录下的提示词文件名。
  // 兼容未迁移的旧「小组/阶段」：仍按两级子目录定位，便于升级时继续读写。
  function stageDirOf(workflowId, stageId) {
    const wfName = listDirs(activeRoot()).find((name) => name === workflowId);
    if (!wfName) return null;
    const id = String(stageId || '');
    const wfDir = path.join(activeRoot(), wfName);
    if (id.includes('/')) {
      const parts = id.split('/');
      if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
      const [groupName, stageName] = parts;
      if ([groupName, stageName].some((n) => n === '.' || n === '..')) return null;
      const stageDir = path.join(wfDir, groupName, stageName);
      try {
        if (!fs.statSync(path.dirname(stageDir)).isDirectory()) return null;
        if (!fs.statSync(stageDir).isDirectory()) return null;
      } catch { return null; }
      return { wfName, dir: stageDir, flat: false };
    }
    if (!id || id === '.' || id === '..' || path.basename(id) !== id) return null;
    if (!id.toLowerCase().endsWith(MD_EXT)) return null;
    const meta = readWorkflowMeta(wfDir);
    const effectiveLang = normLang(meta.language) || normLang(getLocale()) || 'zh-CN';
    const candidates = [
      resolveLangDir(wfDir, effectiveLang),
      wfDir,
      ...listDirs(wfDir).filter((n) => isLangDirName(n)).map((n) => path.join(wfDir, n)),
    ].filter(Boolean);
    for (const d of candidates) {
      const file = path.join(d, id);
      try {
        if (fs.statSync(file).isFile()) return { wfName, dir: d, file, flat: true };
      } catch { /* next */ }
    }
    return null;
  }

  // 在指定阶段追加一个提示词文件（<下一个前缀>_<摘要>.md），同目录内按 trim 去重。
  // 空文本/已存在 → exists；工作流或阶段不存在 → no-stage。
  function addPrompt(workflowId, stageId, text) {
    const plain = String(text == null ? '' : text);
    const key = plain.trim();
    if (!key) return { status: 'exists' };
    const hit = stageDirOf(workflowId, stageId);
    if (!hit) return { status: 'no-stage' };
    const existingFiles = listMd(hit.dir);
    for (const fileName of existingFiles) {
      try {
        if (fs.readFileSync(path.join(hit.dir, fileName), 'utf8').trim() === key) return { status: 'exists' };
      } catch { /* ignore */ }
    }
    const used = new Set(existingFiles);
    const fileName = uniqueFileName(`${nextPrefix(existingFiles)}_${promptSlug(plain)}${MD_EXT}`, used);
    fs.writeFileSync(path.join(hit.dir, fileName), `${plain.replace(/\s+$/, '')}\n`, 'utf8');
    seedStore?.update?.(readAll());
    return { status: 'ok', path: hit.flat ? `${workflowId}/${fileName}` : `${workflowId}/${stageId}/${fileName}` };
  }

  // 用 text 覆盖指定阶段第 index 个提示词文件（保持原文件名）。
  function updatePrompt(workflowId, stageId, index, text) {
    const plain = String(text == null ? '' : text);
    if (!plain.trim()) return { status: 'empty' };
    const hit = stageDirOf(workflowId, stageId);
    if (!hit) return { status: 'no-stage' };
    if (hit.flat) {
      if (!Number.isInteger(index) || index !== 0) return { status: 'out-of-range' };
      fs.writeFileSync(hit.file, `${plain.replace(/\s+$/, '')}\n`, 'utf8');
      seedStore?.update?.(readAll());
      return { status: 'ok', path: `${workflowId}/${path.basename(hit.file)}` };
    }
    const existingFiles = listMd(hit.dir);
    if (!Number.isInteger(index) || index < 0 || index >= existingFiles.length) return { status: 'out-of-range' };
    const fileName = existingFiles[index];
    fs.writeFileSync(path.join(hit.dir, fileName), `${plain.replace(/\s+$/, '')}\n`, 'utf8');
    seedStore?.update?.(readAll());
    return { status: 'ok', path: `${workflowId}/${stageId}/${fileName}` };
  }

  function moveFile(fromRel, toRel) {
    const from = absPath(fromRel);
    const to = absPath(toRel);
    if (!from.toLowerCase().endsWith(MD_EXT) || !to.toLowerCase().endsWith(MD_EXT)) throw new Error('bad-file');
    let st = null;
    try { st = fs.statSync(from); } catch { throw new Error('not-found'); }
    if (!st.isFile()) throw new Error('not-found');
    const parent = path.dirname(to);
    let pst = null;
    try { pst = fs.statSync(parent); } catch { throw new Error('bad-target'); }
    if (!pst.isDirectory()) throw new Error('bad-target');
    if (fs.existsSync(to)) throw new Error('exists');
    fs.renameSync(from, to);
    seedStore?.update?.(readAll());
    return { from: fromRel, to: toRel };
  }

  function setLanguage(workflowId, language) {
    const localName = listDirs(activeRoot()).find((name) => name === workflowId || stripPrefix(name) === stripPrefix(workflowId));
    if (!localName) throw new Error('not-found');
    const wfDir = path.join(activeRoot(), localName);
    const next = normLang(language);
    const meta = readWorkflowMeta(wfDir);
    if (next) meta.language = next;
    else delete meta.language;
    writeWorkflowMeta(wfDir, meta);
    seedStore?.update?.(readAll());
    return { workflowId: localName, language: next };
  }

  function languageOf(workflowId) {
    const localName = listDirs(activeRoot()).find((name) => name === workflowId || stripPrefix(name) === stripPrefix(workflowId));
    if (!localName) return '';
    return normLang(readWorkflowMeta(path.join(activeRoot(), localName)).language);
  }

  function migrateXmlFiles() {
    if (listDirs(dir).length) return false;
    const files = listXml(dir);
    if (!files.length) return false;
    const workflows = [];
    for (const name of files.sort()) {
      try {
        const wfs = parseWorkflowsXml(fs.readFileSync(path.join(dir, name), 'utf8'));
        for (const wf of wfs) workflows.push(wf);
      } catch (e) {
        logger?.warn?.(`workflow file parse failed: ${name}`, (e && e.message) || e);
      }
    }
    if (!workflows.length) return false;
    writeAll(workflows);
    return true;
  }

  // 一次性迁移：目录为空且配置里有 <workflows> 段 -> 拆成文件夹并删掉该段
  function migrateFromConfigXml() {
    if (!configFile || !fs.existsSync(configFile)) return false;
    if (listDirs(dir).length) return false;
    let xml = '';
    try { xml = fs.readFileSync(configFile, 'utf8'); } catch { return false; }
    const wfs = parseWorkflowsXml(xml);
    if (wfs.length) writeAll(wfs);
    const stripped = xml.replace(/[ \t]*<workflows\b[^>]*>[\s\S]*?<\/workflows>\s*/i, '');
    if (stripped !== xml) fs.writeFileSync(configFile, stripped, 'utf8');
    return wfs.length > 0;
  }

  migrateRenamedDefaults();
  if (seed) seedFromDir();
  migrateXmlFiles();
  migrateOldLayout();

  return { readAll, writeAll, tree, readFile, deleteFile, moveFile, addPrompt, updatePrompt, absPath, restoreFromSeed, overwriteAllFromSeed, migrateFromConfigXml, setLanguage, languageOf, dir };
}
