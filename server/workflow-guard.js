// 工作流第一步注入的「分步确认」约定文案走 i18n（共享词条 workflow.stepGuard，中英双语，按当前服务语言取）。
// 纯文本提示词，发给终端里任意 agent（opencode / claude code / 其他），不绑定具体工具。
import fs from 'node:fs';
import path from 'node:path';
import { t, tLang } from './i18n.js';

// 写入工作流目录最前面的系统提示词文件名：按数字前缀升序会作为第一步执行。
export const WORKFLOW_HINT_FILE = '000_系统提示词.md';

export function stepGuard() {
  return t('workflow.stepGuard');
}

// 工作流启动时告诉 Agent 工作流目录与工作目录位置：先查工作流目录，找不到再查工作目录。
export function workflowDirHint(workflowDir, workDir = '', language = '') {
  const dir = String(workflowDir || '').trim();
  if (!dir) return '';
  const cwd = String(workDir || '').trim() || dir;
  return language
    ? tLang(language, 'workflow.dirHint', { dir, cwd })
    : t('workflow.dirHint', { dir, cwd });
}

function normLangName(name) {
  const s = String(name || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return 'zh-CN';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  return '';
}

function hasMdFiles(dir) {
  try { return fs.readdirSync(dir).some((f) => /\.md$/i.test(f)); } catch { return false; }
}

// 找出工作流提示词实际所在目录：语言子目录优先（按指定/当前语言），否则工作流根目录。
function pickPromptDir(wfDir, language = '') {
  let metaLang = '';
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(wfDir, '.workflow.json'), 'utf8'));
    if (meta && typeof meta === 'object') metaLang = String(meta.language || '');
  } catch { /* no meta */ }
  const want = normLangName(language) || normLangName(metaLang) || '';
  let dirs = [];
  try { dirs = fs.readdirSync(wfDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { dirs = []; }
  const langDirs = dirs.filter((n) => normLangName(n));
  if (want) {
    const hit = langDirs.find((n) => normLangName(n) === want);
    if (hit && hasMdFiles(path.join(wfDir, hit))) return path.join(wfDir, hit);
  }
  if (hasMdFiles(wfDir)) return wfDir;
  for (const n of langDirs) {
    const abs = path.join(wfDir, n);
    if (hasMdFiles(abs)) return abs;
  }
  return wfDir;
}

// 把系统提示词写入指定目录下的 000_ 文件（覆盖更新，路径以本次执行为准）。
export function writeWorkflowHintIntoDir(promptDir, workflowDir, workDir = '', language = '') {
  const dir = String(promptDir || '').trim();
  if (!dir) return '';
  try {
    const text = workflowDirHint(workflowDir || dir, workDir, language);
    if (!text) return '';
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, WORKFLOW_HINT_FILE);
    fs.writeFileSync(file, `${text}\n`, 'utf8');
    return file;
  } catch { return ''; }
}

// 在工作流目录最前面落一份 000_ 系统提示词文件：按数字前缀排序会作为第一步执行，
// 告知 Agent 工作流目录与当前工作目录，避免依赖文件找不到。
export function writeWorkflowDirHintFile(workflowDir, workDir = '', language = '') {
  const dir = String(workflowDir || '').trim();
  if (!dir) return '';
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return '';
    return writeWorkflowHintIntoDir(pickPromptDir(dir, language), dir, workDir, language);
  } catch { return ''; }
}

// 仅对「第一步 + 提示词型」步骤前置约定；命令型步骤与后续步骤原样返回。
export function applyStepGuard(text, index, type) {
  if (index !== 0 || type === 'cmd') return text;
  return `${stepGuard()}\n\n${text}`;
}
