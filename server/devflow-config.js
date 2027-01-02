import fs from 'node:fs';
import path from 'node:path';
import { normalizeLocale, detectLocale } from '@devflow/shared/i18n';
import { parseWorkflowXml, fallbackWorkflows } from './workflow-xml.js';
import { serializeWorkflow, decode } from '@devflow/shared/workflow-xml';
import { downloadsDir } from './data-home.js';

export const DEFAULT_AGENT = 'opencode';
// 内置 opencode 离线包下载地址（缺省值；可在 devflow.xml 的 <opencode downloadUrl> 覆盖）
export const DEFAULT_OPENCODE_DOWNLOAD_URL = 'https://gitee.com/slxxzh12/vscode-ai/releases/download/v20261223_135653/opencode-windows-x64_20261012.zip';
// 内置 agent 按名称字母序排列（设置面板/新建会话都沿用该顺序）
export const DEFAULT_AGENTS = [
  { id: 'claude', name: 'claude', cmd: 'claude', resume: 'claude' },
  { id: 'codeagentcli', name: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' },
  { id: 'nga', name: 'nga', cmd: 'nga', resume: 'opencode', statsCmd: 'nga stats --days {days}' },
  { id: 'opencode', name: 'OpenCode', cmd: 'opencode', statsCmd: 'opencode stats --days {days}' },
];

// 已下线的内置 agent：不再出现在默认列表里，并从既有活动配置中移除。
const RETIRED_AGENT_IDS = new Set(['pi', 'codeagent', 'claudecode', 'codex']);

export function defaultConfigFile(baseDir) {
  return path.join(baseDir, 'config', 'devflow.xml');
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`));
  return m ? m[1].trim() : '';
}
function escXml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function buildDefaultConfig() {
  return {
    server: { language: detectLocale(), host: '127.0.0.1' },
    opencode: { downloadUrl: DEFAULT_OPENCODE_DOWNLOAD_URL },
    agents: { default: DEFAULT_AGENT, list: DEFAULT_AGENTS.map((a) => ({ ...a })), chosen: false },
    workflows: fallbackWorkflows(),
  };
}

export function parseDevflowConfig(xml) {
  const defaults = buildDefaultConfig();
  const text = String(xml || '');

  const serverTag = (text.match(/<server\b([^>]*?)\/?>/i) || [])[1] || '';
  const rawLanguage = decode(attr(serverTag, 'language'));
  // language="auto"（或缺失）表示跟随当前机器语言；显式值仍以用户设置为准
  const language = (!rawLanguage || rawLanguage.toLowerCase() === 'auto')
    ? defaults.server.language
    : normalizeLocale(rawLanguage);
  const host = decode(attr(serverTag, 'host')) || defaults.server.host;

  // opencode 离线包下载地址：优先 devflow.xml 的 <opencode downloadUrl>，缺省回退内置默认值
  const opencodeTag = (text.match(/<opencode\b([^>]*?)\/?>/i) || [])[1] || '';
  const opencodeUrl = decode(attr(opencodeTag, 'downloadUrl')) || decode(attr(opencodeTag, 'url')) || defaults.opencode.downloadUrl;

  let list = defaults.agents.list;
  let defAgent = defaults.agents.default;
  let chosen = false;
  const agentsTag = text.match(/<agents\b([^>]*)>([\s\S]*?)<\/agents>/i);
  if (agentsTag) {
    const found = [];
    const re = /<agent\b([^>]*?)\/?>/gi;
    let m;
    while ((m = re.exec(agentsTag[2]))) {
      const id = decode(attr(m[1], 'id'));
      const cmd = decode(attr(m[1], 'cmd'));
      if (id && cmd) {
        const agent = { id, name: decode(attr(m[1], 'name')) || id, cmd };
        const resumeCmd = decode(attr(m[1], 'resumeCmd'));
        const resumeDiscover = decode(attr(m[1], 'resumeDiscover'));
        const resume = decode(attr(m[1], 'resume'));
        const statsCmd = decode(attr(m[1], 'statsCmd'));
        const skillsDir = decode(attr(m[1], 'skillsDir'));
        const runArgs = decode(attr(m[1], 'runArgs'));
        const launchArgs = decode(attr(m[1], 'launchArgs'));
        if (resumeCmd) agent.resumeCmd = resumeCmd;
        if (resumeDiscover) agent.resumeDiscover = resumeDiscover;
        if (resume) agent.resume = resume;
        if (statsCmd) agent.statsCmd = statsCmd;
        if (skillsDir) agent.skillsDir = skillsDir;
        if (runArgs) agent.runArgs = runArgs;
        if (launchArgs) agent.launchArgs = launchArgs;
        found.push(agent);
      }
    }
    if (found.length) list = found;
    const d = decode(attr(agentsTag[1], 'default'));
    defAgent = (d && list.some((a) => a.id === d)) ? d : list[0].id;
    chosen = attr(agentsTag[1], 'chosen') === '1';
  }

  const workflows = parseWorkflowXml(text);
  return {
    server: { language, host },
    opencode: { downloadUrl: opencodeUrl },
    agents: { default: defAgent, list, chosen },
    workflows: workflows.length ? workflows : fallbackWorkflows(),
  };
}

function agentTag(a) {
  const attrs = [`id="${escXml(a.id)}"`, `name="${escXml(a.name)}"`, `cmd="${escXml(a.cmd)}"`];
  if (a.resumeCmd) attrs.push(`resumeCmd="${escXml(a.resumeCmd)}"`);
  if (a.resumeDiscover) attrs.push(`resumeDiscover="${escXml(a.resumeDiscover)}"`);
  if (a.resume) attrs.push(`resume="${escXml(a.resume)}"`);
  if (a.statsCmd) attrs.push(`statsCmd="${escXml(a.statsCmd)}"`);
  if (a.skillsDir) attrs.push(`skillsDir="${escXml(a.skillsDir)}"`);
  if (a.runArgs) attrs.push(`runArgs="${escXml(a.runArgs)}"`);
  if (a.launchArgs) attrs.push(`launchArgs="${escXml(a.launchArgs)}"`);
  return `<agent ${attrs.join(' ')} />`;
}

export function serializeDevflowConfig(cfg) {
  const agents = cfg.agents.list
    .map((a) => `    ${agentTag(a)}`)
    .join('\n');
  const wfs = cfg.workflows.map(serializeWorkflow).join('\n\n');
  const opencodeUrl = (cfg.opencode && cfg.opencode.downloadUrl) || DEFAULT_OPENCODE_DOWNLOAD_URL;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- DevFlow 统一配置：server（端口/语言）+ opencode（离线包下载地址）+ agents（默认 Agent 列表）+ workflows（工作流/提示语） -->
<devflow>
  <server language="${escXml(cfg.server.language)}" host="${escXml(cfg.server.host || '127.0.0.1')}" />

  <opencode downloadUrl="${escXml(opencodeUrl)}" />

  <agents default="${escXml(cfg.agents.default)}"${cfg.agents.chosen ? ' chosen="1"' : ''}>
${agents}
  </agents>

  <workflows>
${wfs}
  </workflows>
</devflow>
`;
}

export function ensureConfigFile(file) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeDevflowConfig(buildDefaultConfig()), 'utf8');
  return true;
}

// 把缺失的内置 agent 追加到 <agents> 末尾（保留用户已有内容与默认选择）。
// 目的：升级后新增的内置 agent 对既有实例也可见，无需用户手改 devflow.xml。
export function ensureBuiltinAgents(file, builtins = DEFAULT_AGENTS) {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const xml = fs.readFileSync(file, 'utf8');
    const block = xml.match(/<agents\b[^>]*>([\s\S]*?)<\/agents>/i);
    if (!block) return [];
    const existing = new Set();
    const re = /<agent\b([^>]*?)\/?>/gi;
    let m;
    while ((m = re.exec(block[1]))) {
      const id = decode(attr(m[1], 'id'));
      if (id) existing.add(id);
    }
    const missing = (Array.isArray(builtins) ? builtins : []).filter((a) => a && a.id && !existing.has(a.id));
    if (!missing.length) return [];
    const closeAt = block.index + block[0].length - '</agents>'.length;
    if (closeAt < 0) return [];
    const lines = missing.map((a) => `    ${agentTag(a)}`).join('\n');
    const before = xml.slice(0, closeAt).replace(/\s*$/, '');
    const after = xml.slice(closeAt);
    fs.writeFileSync(file, `${before}\n${lines}\n  ${after}`, 'utf8');
    return missing.map((a) => a.id);
  } catch {
    return [];
  }
}

// 从活动配置中移除已下线的内置 agent（只删对应整行，保留其余内容）。
export function removeRetiredAgents(file, retired = RETIRED_AGENT_IDS) {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const xml = fs.readFileSync(file, 'utf8');
    const ids = retired instanceof Set ? retired : new Set(retired);
    const removed = [];
    const kept = [];
    for (const line of xml.split(/\r?\n/)) {
      const tag = line.match(/<agent\b([^>]*?)\/?>/i);
      const id = tag ? decode(attr(tag[1], 'id')) : '';
      if (id && ids.has(id)) removed.push(id);
      else kept.push(line);
    }
    if (removed.length) fs.writeFileSync(file, kept.join('\n'), 'utf8');
    return removed;
  } catch {
    return [];
  }
}

// 解析运行时活动配置：优先 <dataHome>/ports/<端口>/downloads/devflow.xml；不存在则从仓库模板 seed（不覆盖已存在的）
export function resolveActiveConfigFile(baseDir, port) {
  const dir = downloadsDir(port);
  const active = path.join(dir, 'devflow.xml');
  if (fs.existsSync(active)) {
    ensureBuiltinAgents(active);
    removeRetiredAgents(active);
    return active;
  }
  fs.mkdirSync(dir, { recursive: true });        // 失败向上抛出 → 启动失败
  const template = defaultConfigFile(baseDir);
  if (fs.existsSync(template)) fs.copyFileSync(template, active);
  else fs.writeFileSync(active, serializeDevflowConfig(buildDefaultConfig()), 'utf8');
  ensureBuiltinAgents(active);
  removeRetiredAgents(active);
  return active;
}

export function loadDevflowConfig(file) {
  try {
    if (fs.existsSync(file)) return parseDevflowConfig(fs.readFileSync(file, 'utf8'));
  } catch { /* fallthrough */ }
  return buildDefaultConfig();
}

export function updateServerAttrs(file, patch = {}) {
  ensureConfigFile(file);
  let xml = fs.readFileSync(file, 'utf8');
  const m = xml.match(/<server\b([^>]*?)\s*\/?>/i);
  const cur = m ? m[1] : '';
  const curLanguage = decode(attr(cur, 'language'));
  const language = patch.language != null
    ? normalizeLocale(patch.language)
    : (!curLanguage || curLanguage.toLowerCase() === 'auto' ? detectLocale() : normalizeLocale(curLanguage));
  const host = patch.host != null
    ? (String(patch.host).trim() || '127.0.0.1')
    : (decode(attr(cur, 'host')) || '127.0.0.1');
  const tag = `<server language="${language}" host="${escXml(host)}" />`;
  if (m) xml = xml.slice(0, m.index) + tag + xml.slice(m.index + m[0].length);
  else xml = xml.replace(/<devflow(\s*)>/i, `<devflow$1>\n  ${tag}`);
  fs.writeFileSync(file, xml, 'utf8');
  return { language, host };
}

// 改写 <agents> 开标签的 default 与 chosen="1"，保留其余内容（含注释/工作流）
export function updateAgentsDefault(file, id) {
  ensureConfigFile(file);
  let xml = fs.readFileSync(file, 'utf8');
  const m = xml.match(/<agents\b([^>]*?)>/i);
  const cur = m ? m[1] : '';
  const rest = cur
    .replace(/\s*default\s*=\s*"[^"]*"/i, '')
    .replace(/\s*chosen\s*=\s*"[^"]*"/i, '')
    .trim();
  const tag = `<agents${rest ? ` ${rest}` : ''} default="${escXml(String(id))}" chosen="1">`;
  if (m) xml = xml.slice(0, m.index) + tag + xml.slice(m.index + m[0].length);
  fs.writeFileSync(file, xml, 'utf8');
  return { default: String(id), chosen: true };
}

// 更新活动配置的 <agents> 列表（设置面板保存）：更新 id/name/cmd/launchArgs，
// 同 id 已有的其它属性（resume/statsCmd/runArgs 等）原样保留；重新序列化 <agents> 块，其它内容不动。
export function updateAgents(file, agents = []) {
  const cur = loadDevflowConfig(file);
  const prevById = new Map((cur.agents.list || []).map((a) => [a.id, a]));
  const list = [];
  const seen = new Set();
  for (const raw of Array.isArray(agents) ? agents : []) {
    const id = String((raw && raw.id) || '').trim();
    const cmd = String((raw && raw.cmd) || '').trim();
    if (!id || !cmd || seen.has(id)) continue;
    seen.add(id);
    const prev = prevById.get(id) || {};
    const next = { ...prev, id, name: String((raw && raw.name) || '').trim() || id, cmd };
    const launchArgs = raw && raw.launchArgs != null ? String(raw.launchArgs).trim() : '';
    if (launchArgs) next.launchArgs = launchArgs;
    else delete next.launchArgs;
    list.push(next);
  }
  if (!list.length) {
    const e = new Error('bad-agents');
    e.code = 'bad-agents';
    throw e;
  }
  const def = list.some((a) => a.id === cur.agents.default) ? cur.agents.default : list[0].id;
  ensureConfigFile(file);
  const tag = `<agents default="${escXml(def)}"${cur.agents.chosen ? ' chosen="1"' : ''}>\n${list.map((a) => `    ${agentTag(a)}`).join('\n')}\n  </agents>`;
  let xml = fs.readFileSync(file, 'utf8');
  const block = xml.match(/<agents\b[^>]*>[\s\S]*?<\/agents>/i);
  if (block) xml = xml.slice(0, block.index) + tag + xml.slice(block.index + block[0].length);
  else xml = xml.replace(/<\/devflow>/i, `  ${tag}\n</devflow>`);
  fs.writeFileSync(file, xml, 'utf8');
  return { default: def, list };
}

// 校验 id 存在于当前 agent 列表后写盘；未知 id 抛 code='bad-agent'
export function setDefaultAgent(file, id) {
  const cfg = loadDevflowConfig(file);
  const target = String(id || '');
  if (!(cfg.agents.list || []).some((a) => a.id === target)) {
    const e = new Error('bad-agent');
    e.code = 'bad-agent';
    throw e;
  }
  return updateAgentsDefault(file, target);
}

// 校验一份工作流定义（workflow → stages → prompts）
export function validateWorkflows(workflows) {
  if (!Array.isArray(workflows)) throw new Error('workflows must be an array');
  return workflows.map((w, wi) => {
    const id = String(w && w.id || `wf-${wi}`).trim();
    const label = String(w && (w.label || w.id) || id).trim();
    const stages = Array.isArray(w && w.stages) ? w.stages : [];
    const prio = Number(w && w.priority);
    const rawLang = String(w && w.language || '').trim().toLowerCase();
    const language = !rawLang ? '' : (rawLang.startsWith('zh') ? 'zh-CN' : (rawLang.startsWith('en') ? 'en' : ''));
    return {
      id: id || `wf-${wi}`,
      label: label || id || `wf-${wi}`,
      ...(Number.isFinite(prio) && prio ? { priority: prio } : {}),
      ...(language ? { language } : {}),
      stages: stages.map((s, si) => {
        const sid = String(s && s.id || `st-${si}`).trim();
        return {
          id: sid || `st-${si}`,
          label: String(s && (s.label || s.id) || sid || `st-${si}`).trim(),
          group: String(s && s.group || '').trim(),
          prompts: (Array.isArray(s && s.prompts) ? s.prompts : []).map((p) => String(p)).filter((p) => p.trim() !== ''),
        };
      }),
    };
  });
}

// 用新的 workflows 覆盖 config 的 <workflows> 段（保留 server/agents）；seedStore 传入时同步刷新工作流种子表
export function updateWorkflows(file, workflows, seedStore = null) {
  const list = validateWorkflows(workflows);
  const cur = loadDevflowConfig(file);
  fs.writeFileSync(file, serializeDevflowConfig({ server: cur.server, opencode: cur.opencode, agents: cur.agents, workflows: list }), 'utf8');
  seedStore?.update?.(list);
  return list;
}
