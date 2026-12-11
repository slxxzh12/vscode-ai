import fs from 'node:fs';
import path from 'node:path';
import { parseWorkflowsXml, sortWorkflows } from '@devflow/shared/workflow-xml';
import { validateWorkflows } from './devflow-config.js';

const PREFIX_RE = /^(\d+)_/;
const MD_EXT = '.md';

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

// 工作流目录结构（2 级）：
//   <workflows>/100_工作流/200_提示词.md
// 工作流文件夹名（含数字前缀）就是 id，显示名称去掉前缀；同一层按数字前缀升序。
// 只读扫描，不做 seed / 迁移 / 写盘；同时兼容尚未迁移的旧多级目录。
// 用于当前项目目录下的 `.opencode/workflows/` 等外部只读来源。
export function readWorkflowsDir(dir, logger = null) {
  const out = [];
  for (const wfName of listDirs(dir)) {
    const wfDir = path.join(dir, wfName);
    const stages = [];
    // 2 级扁平结构：工作流目录下直接放 .md，每个文件视为一个阶段（group 为空）
    const stageFiles = listFiles(wfDir);
    for (const fileName of listMd(wfDir)) {
      try {
        let text = fs.readFileSync(path.join(wfDir, fileName), 'utf8').replace(/\s+$/, '');
        if (!text.trim()) continue;
        const base = fileName.replace(/\.md$/i, '');
        // 随附脚本：同目录下与提示词同名（去扩展名相同）的非 .md 文件（如 N_xxx.js/.ps1/.sh）。
        // 把其绝对路径追加进提示词，Agent 可像 skill 脚本一样直接执行。
        const scripts = stageFiles.filter((f) => f !== fileName && !/\.md$/i.test(f) && f.replace(/\.[^.]+$/, '') === base);
        if (scripts.length) {
          text += '\n\n> Bundled scripts (run as needed):\n' + scripts.map((s) => `> - ${path.join(wfDir, s)}`).join('\n');
        }
        stages.push({
          id: fileName,
          label: stripAllPrefixes(base),
          group: '',
          prompts: [text],
        });
      } catch (e) {
        logger?.warn?.(`workflow skill read failed: ${fileName}`, (e && e.message) || e);
      }
    }
    // 兼容旧的四级结构：工作流/小组/阶段/技能.md
    for (const groupName of listDirs(wfDir)) {
      const groupDir = path.join(wfDir, groupName);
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
        stages.push({
          id: `${groupName}/${stageName}`,
          label: stripPrefix(stageName),
          group: stripPrefix(groupName),
          prompts,
        });
      }
    }
    out.push({ id: wfName, label: stripPrefix(wfName), priority: -prefixOf(wfName), stages });
  }
  return sortWorkflows(out);
}

export function createWorkflowStore({ dir, configFile = null, seedDir = null, seedStore = null, logger = console, seed = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });

  // 从包内 .opencode/workflows 补齐默认工作流：同名工作流只解压一次（不覆盖、不重复），
  // 数据目录里没有的新工作流才复制进来。
  // 升级兼容：同名默认工作流若是旧的多级目录结构，先删除再复制新的 2 级结构。
  function seedFromDir() {
    if (!seedDir || !fs.existsSync(seedDir)) return false;
    const layoutFile = path.join(dir, '.layout');
    let layout = '';
    try { layout = fs.readFileSync(layoutFile, 'utf8').trim(); } catch { /* first run */ }
    const upgrade = layout !== '2';
    const existing = new Map(listDirs(dir).map((name) => [stripPrefix(name), name]));
    let copied = false;
    for (const name of listDirs(seedDir)) {
      const label = stripPrefix(name);
      const localName = existing.get(label);
      if (localName) {
        // 只在升级时删除旧的多级默认工作流；之后保留用户编辑，不再覆盖。
        if (!upgrade) continue;
        const localDir = path.join(dir, localName);
        if (listDirs(localDir).length === 0) continue;
        try {
          fs.rmSync(localDir, { recursive: true, force: true });
          copyTree(path.join(seedDir, name), localDir);
          copied = true;
        } catch (e) {
          logger?.warn?.('workflow upgrade reseed failed', localName, (e && e.message) || e);
        }
        continue;
      }
      const to = path.join(dir, name);
      if (fs.existsSync(to)) continue;
      try {
        copyTree(path.join(seedDir, name), to);
        existing.set(label, name);
        copied = true;
      } catch (e) {
        logger?.warn?.('workflow seed copy failed', name, (e && e.message) || e);
      }
    }
    if (upgrade) {
      try { fs.writeFileSync(layoutFile, '2\n', 'utf8'); } catch { /* best-effort */ }
    }
    return copied;
  }

  // 用包内默认目录覆盖指定的本地工作流（按去掉数字前缀后的名称匹配）。
  // 只覆盖该工作流，保留本地文件夹名/排序；其他工作流不受影响。
  function restoreFromSeed(workflowId) {
    if (!seedDir || !fs.existsSync(seedDir)) throw new Error('no-seed');
    const localName = listDirs(dir).find((name) => name === workflowId || stripPrefix(name) === stripPrefix(workflowId));
    if (!localName) throw new Error('not-found');
    const label = stripPrefix(localName);
    const seedName = listDirs(seedDir).find((name) => stripPrefix(name) === label);
    if (!seedName) throw new Error('no-default');
    const from = path.join(seedDir, seedName);
    const to = path.join(dir, localName);
    fs.rmSync(to, { recursive: true, force: true });
    copyTree(from, to);
    seedStore?.update?.(readAll());
    return { workflowId: localName, label };
  }

  // 用包内默认目录强制覆盖全部同名本地工作流，并补齐包内新增工作流；
  // 不在包内的本地额外工作流保留，避免误删用户自建内容。
  function overwriteAllFromSeed() {
    if (!seedDir || !fs.existsSync(seedDir)) throw new Error('no-seed');
    const localNames = listDirs(dir);
    const seedNames = listDirs(seedDir);
    let overwritten = 0;
    let added = 0;
    for (const seedName of seedNames) {
      const label = stripPrefix(seedName);
      const localName = localNames.find((name) => stripPrefix(name) === label);
      if (localName) {
        const to = path.join(dir, localName);
        fs.rmSync(to, { recursive: true, force: true });
        copyTree(path.join(seedDir, seedName), to);
        overwritten += 1;
      } else {
        const to = path.join(dir, seedName);
        if (!fs.existsSync(to)) {
          copyTree(path.join(seedDir, seedName), to);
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
        try { fs.rmSync(path.join(wfDir, groupName), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  }

  function readAll() {
    return readWorkflowsDir(dir, logger);
  }

  // 写盘只保留 2 级：<工作流目录>/<数字前缀_提示词>.md。
  // 一个阶段的多个提示词会拆成多个文件（每个提示词一个文件）。
  function writeAll(list) {
    const clean = validateWorkflows(list);
    const existingWf = new Set(listDirs(dir));
    const wantedWf = new Set();
    for (const wf of clean) {
      const wfName = folderName(wf.id, wf.label, wantedWf);
      const wfDir = path.join(dir, wfName);
      fs.mkdirSync(wfDir, { recursive: true });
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
          fs.writeFileSync(path.join(wfDir, fileName), `${prompt.replace(/\s+$/, '')}\n`, 'utf8');
        });
      }
      for (const fileName of listMd(wfDir)) {
        if (!usedFiles.has(fileName)) {
          try { fs.rmSync(path.join(wfDir, fileName), { force: true }); } catch { /* ignore */ }
        }
      }
      // 2 级结构下工作流目录里不应再有子目录；旧目录内容已由 migrateOldLayout 压平。
      for (const dirName of listDirs(wfDir)) {
        try { fs.rmSync(path.join(wfDir, dirName), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    for (const oldWf of existingWf) {
      if (!wantedWf.has(oldWf)) {
        try { fs.rmSync(path.join(dir, oldWf), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    for (const name of listXml(dir)) {
      try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* ignore */ }
    }
    seedStore?.update?.(clean);
    return readAll();
  }

  function absPath(rel) {
    const root = path.resolve(dir);
    const abs = path.resolve(root, String(rel || ''));
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('bad-path');
    return abs;
  }

  function tree(workflowId = '') {
    const all = listDirs(dir);
    const names = workflowId ? all.filter((n) => n === workflowId) : all;
    return names.map((wfName) => {
      const wfDir = path.join(dir, wfName);
      const flatFiles = listMd(wfDir).map((fileName) => ({
        name: fileName,
        type: 'file',
        path: `${wfName}/${fileName}`,
        abs: absPath(`${wfName}/${fileName}`),
      }));
      const groupDirs = listDirs(wfDir).map((groupName) => ({
        name: groupName,
        type: 'dir',
        path: `${wfName}/${groupName}`,
        abs: absPath(`${wfName}/${groupName}`),
        children: listDirs(path.join(wfDir, groupName)).map((stageName) => ({
          name: stageName,
          type: 'dir',
          path: `${wfName}/${groupName}/${stageName}`,
          abs: absPath(`${wfName}/${groupName}/${stageName}`),
          children: listMd(path.join(wfDir, groupName, stageName)).map((fileName) => ({
            name: fileName,
            type: 'file',
            path: `${wfName}/${groupName}/${stageName}/${fileName}`,
            abs: absPath(`${wfName}/${groupName}/${stageName}/${fileName}`),
          })),
        })),
      }));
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
    const wfName = listDirs(dir).find((name) => name === workflowId);
    if (!wfName) return null;
    const id = String(stageId || '');
    const wfDir = path.join(dir, wfName);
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
    const file = path.join(wfDir, id);
    try {
      if (!fs.statSync(file).isFile()) return null;
    } catch { return null; }
    return { wfName, dir: wfDir, file, flat: true };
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

  if (seed) seedFromDir();
  migrateXmlFiles();
  migrateOldLayout();

  return { readAll, writeAll, tree, readFile, deleteFile, moveFile, addPrompt, updatePrompt, absPath, restoreFromSeed, overwriteAllFromSeed, migrateFromConfigXml, dir };
}
