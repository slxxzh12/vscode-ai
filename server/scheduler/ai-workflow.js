import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeWorkflowDirHintFile } from '../workflow-guard.js';

// 一次性 AI 任务的临时工作流根目录（与 workflows_timer_subtask 同级）。
export const AI_WORKFLOW_DIR = 'workflows_ai_subtask';

function two(n) { return String(n).padStart(2, '0'); }
function stampOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

// 把一次性 AI 任务的提示词写成一个真实的工作流目录：<dataDir>/workflows_ai_subtask/<stamp>_<hash>/100_提示词.md
export function createAiWorkflow({ dataDir, prompt, workDir = '', language = '', now = Date.now } = {}) {
  const text = String(prompt ?? '');
  if (!dataDir || !text.trim()) return { error: 'bad-args' };
  const at = typeof now === 'function' ? now() : now;
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 6);
  const id = `${stampOf(at)}_${hash}`;
  const dir = path.join(dataDir, AI_WORKFLOW_DIR, id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '100_提示词.md'), text.endsWith('\n') ? text : `${text}\n`, 'utf8');
    writeWorkflowDirHintFile(dir, workDir, language);
    return { dir, id };
  } catch (e) {
    return { error: 'create-failed', message: String((e && e.message) || e) };
  }
}

// 清理超过 maxAgeDays 的临时工作流目录。
export function pruneAiWorkflows({ dataDir, maxAgeDays = 30, now = Date.now } = {}) {
  const root = dataDir ? path.join(dataDir, AI_WORKFLOW_DIR) : '';
  if (!root || !fs.existsSync(root)) return { removed: 0 };
  const at = typeof now === 'function' ? now() : now;
  const cutoff = at - maxAgeDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    let mt = 0;
    try { mt = fs.statSync(dir).mtimeMs; } catch { continue; }
    if (mt < cutoff) {
      try { fs.rmSync(dir, { recursive: true, force: true }); removed += 1; } catch { /* ignore */ }
    }
  }
  return { removed };
}
