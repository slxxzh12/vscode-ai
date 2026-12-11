// 直接往「定时任务/任务队列」添加并运行一个 AI 任务（不依赖、不修改代码生成流水线）。
// 用法：
//   node scripts/df-add-task.mjs --prompt "编码提示词" [--name 任务名] [--cwd 代码仓路径]
//   node scripts/df-add-task.mjs --prompt-file plan.md --cwd D:\repo
//   node scripts/df-add-task.mjs --prompt "..." --port 33333
// 说明：--prompt 里应写清楚 编码方案/知识/方案/代码仓位置；本脚本只负责“建任务 + 入队运行”。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}
const port = arg('port') || process.env.DEVFLOW_PORT
  || (fs.existsSync(path.join(appDir, 'data', 'port.txt')) ? fs.readFileSync(path.join(appDir, 'data', 'port.txt'), 'utf8').trim() : '22222');
const base = `http://127.0.0.1:${port}`;
const name = arg('name', '定时编码任务');
const cwd = arg('cwd', '');
const promptFile = arg('prompt-file', '');
const prompt = promptFile ? fs.readFileSync(promptFile, 'utf8') : arg('prompt', '');
if (!String(prompt || '').trim()) { console.error('缺少提示词：传 --prompt 或 --prompt-file'); process.exit(1); }

const body = {
  name,
  enabled: true,
  type: 'ai',
  ai: { source: 'prompt', prompt: String(prompt) },
  schedule: { mode: 'interval', interval: { every: 30, unit: 'minute' } },
  ...(cwd ? { cwd } : {}),
};
const created = await fetch(`${base}/api/scheduler/tasks`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json()).catch((e) => ({ error: String(e && e.message || e) }));
const id = (created && created.task && created.task.id) || (created && created.id) || '';
if (!id) { console.error('创建任务失败：', JSON.stringify(created)); process.exit(1); }
const run = await fetch(`${base}/api/scheduler/tasks/${encodeURIComponent(id)}/run`, { method: 'POST' })
  .then((r) => r.json()).catch((e) => ({ error: String(e && e.message || e) }));
console.log(JSON.stringify({ ok: true, taskId: id, base, run }));
