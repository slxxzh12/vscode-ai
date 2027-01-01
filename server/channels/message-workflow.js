import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempWorkflowRoot } from '../workflow-local.js';
import { writeWorkflowDirHintFile } from '../workflow-guard.js';

function two(n) { return String(n).padStart(2, '0'); }

function stampOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

// 每条通道用户消息落成一个临时工作流：<工作目录>/.opencode/workflows_temp/<时间_id>/100_提示词.md
export function createMessageWorkflow({ projectRoot, prompt, language = '', now = Date.now } = {}) {
  const root = String(projectRoot || '').trim();
  const base = tempWorkflowRoot(root);
  if (!base) return { error: 'bad-workdir' };
  const text = String(prompt ?? '');
  if (!text.trim()) return { error: 'empty-prompt' };
  const at = typeof now === 'function' ? now() : now;
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 6);
  let id = `${stampOf(at)}_${hash}`;
  let dir = path.join(base, id);
  if (fs.existsSync(dir)) {
    id = `${id}_${crypto.randomBytes(2).toString('hex')}`;
    dir = path.join(base, id);
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '100_\u63d0\u793a\u8bcd.md');
    fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
    writeWorkflowDirHintFile(dir, root, language);
    return { dir, id, root: base, file };
  } catch (e) {
    return { error: 'create-failed', message: String((e && e.message) || e) };
  }
}
