// 在运行中的 AI 作业里往「定时任务/任务队列」添加任务。
// 依赖作业环境变量：DEVFLOW_JOB_CALLBACK（推导服务地址）、DEVFLOW_JOB_ID、DEVFLOW_JOB_TOKEN。
// 用法：
//   node queue-add.mjs --prompt "写一份周报" --name 周报 --once --run
//   node queue-add.mjs --prompt-file plan.md --every 2 hour
//   node queue-add.mjs --shell "git pull" --once --run
//   node queue-add.mjs --command-name review --schedule '{"mode":"interval","interval":{"every":1,"unit":"day"}}'
//   node queue-add.mjs --json-file task.json
import fs from 'node:fs';

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}
function hasFlag(name) {
  return process.argv.includes('--' + name);
}

const callbackRaw = String(process.env.DEVFLOW_JOB_CALLBACK || '').trim();
const callbackUrl = callbackRaw ? (() => { try { return new URL(callbackRaw); } catch { return null; } })() : null;
const base = String(arg('base') || process.env.DEVFLOW_QUEUE_BASE || (callbackUrl ? callbackUrl.origin : '')).replace(/\/+$/, '');
const jobId = String(arg('job-id') || process.env.DEVFLOW_JOB_ID || (callbackUrl && callbackUrl.pathname.split('/')[4] ? decodeURIComponent(callbackUrl.pathname.split('/')[4]) : '')).trim();
const token = String(arg('token') || process.env.DEVFLOW_JOB_TOKEN || '').trim();
if (!base || !jobId || !token) {
  console.error('missing job context: DEVFLOW_JOB_ID / DEVFLOW_JOB_TOKEN / DEVFLOW_JOB_CALLBACK are required (queue-add only works inside a running scheduler job)');
  process.exit(2);
}

let body = {};
const jsonInline = arg('json');
const jsonFile = arg('json-file');
if (jsonFile) {
  body = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
} else if (jsonInline) {
  body = JSON.parse(jsonInline);
}
if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};

const promptFile = arg('prompt-file');
const promptArg = arg('prompt');
const commandName = arg('command-name');
const shell = arg('shell');
const typeArg = arg('type');
if (typeArg) body.type = typeArg;
if (shell) {
  body.type = 'shell';
  body.command = shell;
}
if (commandName) {
  body.type = body.type || 'ai';
  body.ai = { ...(body.ai || {}), source: 'command', commandName };
}
if (promptFile || promptArg) {
  const prompt = promptFile ? fs.readFileSync(promptFile, 'utf8') : promptArg;
  body.type = body.type || 'ai';
  body.ai = { ...(body.ai || {}), source: 'prompt', prompt: String(prompt) };
}

const name = arg('name');
if (name) body.name = name;
if (!body.name) {
  const seed = (body.ai && body.ai.prompt) || commandName || shell || 'skill-task';
  body.name = String(seed).trim().split(/\r?\n/)[0].slice(0, 40) || 'skill-task';
}
const cwd = arg('cwd');
if (cwd) body.cwd = cwd;
if (hasFlag('once') || body.once === true) {
  body.once = true;
  if (body.enabled === undefined) body.enabled = false;
} else if (body.once === undefined) {
  body.once = false;
}

const scheduleArg = arg('schedule');
if (scheduleArg) {
  body.schedule = JSON.parse(scheduleArg);
} else if (arg('daily')) {
  body.schedule = { mode: 'daily', daily: { at: arg('daily'), weekdays: [] } };
} else if (arg('every')) {
  const every = Number(arg('every'));
  const unitIdx = process.argv.indexOf('--every') + 2;
  const unit = process.argv[unitIdx] && !process.argv[unitIdx].startsWith('--') ? process.argv[unitIdx] : 'minute';
  body.schedule = { mode: 'interval', interval: { every, unit } };
} else if (!body.schedule && !body.once) {
  body.schedule = { mode: 'interval', interval: { every: 30, unit: 'minute' } };
} else if (!body.schedule && body.once) {
  body.schedule = { mode: 'interval', interval: { every: 365, unit: 'day' } };
}

if (hasFlag('run')) body.run = true;

let res;
try {
  res = await fetch(`${base}/api/scheduler/agent/tasks`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DF-Job-Id': jobId,
      'X-DF-Job-Token': token,
    },
    body: JSON.stringify(body),
  });
} catch (e) {
  console.error(`queue-add request failed: ${String((e && e.message) || e)}`);
  process.exit(1);
}
const text = await res.text();
let data;
try { data = JSON.parse(text || '{}'); } catch { data = { raw: text }; }
if (!res.ok) {
  console.error(JSON.stringify(data));
  process.exit(1);
}
console.log(JSON.stringify(data));
