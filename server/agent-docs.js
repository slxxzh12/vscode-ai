import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REF_TEMPLATE = path.join(__dirname, '..', 'config', 'doc-agents', 'agent-ref.md');

// 写入 AGENTS.md 的幂等标记：存在则不再重复插入。
export const AGENT_DOCS_REF_MARKER = '<!-- devflow:agent-docs-ref -->';
export const AGENT_DOCS_VOID_DIR = '.void';
export const AGENT_DOCS_RULES_FILE = 'devflow-docs-rules.md';

function readRefTemplate(templateFile) {
  try {
    return fs.readFileSync(templateFile, 'utf8').trimEnd();
  } catch {
    // 模板缺失时用英文兜底，避免把中文文案写进服务端代码（check-i18n）。
    return `${AGENT_DOCS_REF_MARKER}\n> Read \`{{file}}\` for the documentation directory structure before writing docs.`;
  }
}

export function buildAgentDocsRef(relPath, { templateFile = DEFAULT_REF_TEMPLATE } = {}) {
  return readRefTemplate(templateFile).replace(/\{\{\s*file\s*\}\}/g, relPath).trimEnd();
}

// 在 Agent 工作目录准备文档编写约束：
// - 没有 .void 目录则创建；
// - 约束正文写成 .void/devflow-docs-rules.md（已存在不覆盖）；
// - AGENTS.md 最前面插入一行指向该文件的相对路径（无则创建、已有则前置、幂等）。
export function ensureAgentDocsConstraint(dir, { section = '', templateFile = DEFAULT_REF_TEMPLATE } = {}) {
  const base = String(dir || '').trim();
  if (!base) return { ok: false, error: 'no-dir' };
  const voidDir = path.join(base, AGENT_DOCS_VOID_DIR);
  const rulesFile = path.join(voidDir, AGENT_DOCS_RULES_FILE);
  const agentsFile = path.join(base, 'AGENTS.md');
  const relPath = `${AGENT_DOCS_VOID_DIR}/${AGENT_DOCS_RULES_FILE}`;
  const out = { ok: true, dir: base, voidDir, rulesFile, agentsFile, createdVoid: false, wroteRules: false, agents: '' };
  try {
    if (!fs.existsSync(voidDir)) {
      fs.mkdirSync(voidDir, { recursive: true });
      out.createdVoid = true;
    }
    if (!fs.existsSync(rulesFile)) {
      const body = String(section || '').trim() || '# Documentation rules\n';
      fs.writeFileSync(rulesFile, body.endsWith('\n') ? body : `${body}\n`, 'utf8');
      out.wroteRules = true;
    }
    const ref = buildAgentDocsRef(relPath, { templateFile });
    if (!fs.existsSync(agentsFile)) {
      fs.writeFileSync(agentsFile, `${ref}\n`, 'utf8');
      out.agents = 'created';
    } else {
      const cur = fs.readFileSync(agentsFile, 'utf8');
      if (cur.includes(AGENT_DOCS_REF_MARKER)) {
        out.agents = 'exists';
      } else {
        fs.writeFileSync(agentsFile, `${ref}\n\n${cur}`, 'utf8');
        out.agents = 'prepended';
      }
    }
    return out;
  } catch (e) {
    return { ok: false, dir: base, error: (e && e.code) || 'write-failed', message: (e && e.message) || String(e) };
  }
}
