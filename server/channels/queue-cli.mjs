// 供对话中的 AI Agent 通过环境变量调用：往任务队列添加任务。
// 环境变量由黑洞软件注入：DEVFLOW_CHANNELS_API / DEVFLOW_CHANNEL_TOKEN。
import fs from 'node:fs';

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}
function hasFlag(name) { return process.argv.includes('--' + name); }

const base = String(process.env.DEVFLOW_CHANNELS_API || arg('base') || '').replace(/\/+$/, '');
const token = String(process.env.DEVFLOW_CHANNEL_TOKEN || arg('token') || '').trim();
if (!base || !token) {
  console.error('missing channel context: DEVFLOW_CHANNELS_API / DEVFLOW_CHANNEL_TOKEN');
  process.exit(2);
}
const body = {};
const jsonFile = arg('json-file');
const jsonInline = arg('json');
if (jsonFile) Object.assign(body, JSON.parse(fs.readFileSync(jsonFile, 'utf8')));
else if (jsonInline) Object.assign(body, JSON.parse(jsonInline));

if (arg('type')) body.type = arg('type');
const promptFile = arg('prompt-file');
if (promptFile || arg('prompt')) {
  const prompt = promptFile ? fs.readFileSync(promptFile, 'utf8') : arg('prompt');
  body.type = body.type || 'ai';
  body.ai = { ...(body.ai || {}), source: 'prompt', prompt: String(prompt) };
}
if (arg('shell')) { body.type = 'shell'; body.command = arg('shell'); }
const name = arg('name');
if (name) body.name = name;
if (!body.name) body.name = String((body.ai && body.ai.prompt) || arg('shell') || 'channel-task').trim().split(/\r?\n/)[0].slice(0, 40) || 'channel-task';
if (arg('cwd')) body.cwd = arg('cwd');
if (hasFlag('once') || body.once === true) { body.once = true; if (body.enabled === undefined) body.enabled = false; }
if (hasFlag('run')) body.run = true;
const schedule = arg('schedule');
if (schedule) body.schedule = JSON.parse(schedule);
else if (arg('daily')) body.schedule = { mode: 'daily', daily: { at: arg('daily'), weekdays: [] } };
else if (arg('every')) {
  const every = Number(arg('every'));
  const idx = process.argv.indexOf('--every') + 2;
  const unit = process.argv[idx] && !process.argv[idx].startsWith('--') ? process.argv[idx] : 'minute';
  body.schedule = { mode: 'interval', interval: { every, unit } };
} else if (!body.schedule) {
  body.schedule = body.once ? { mode: 'interval', interval: { every: 365, unit: 'day' } } : { mode: 'interval', interval: { every: 30, unit: 'minute' } };
}

let res;
try {
  res = await fetch(`${base}/api/scheduler/agent/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DF-Channel-Token': token },
    body: JSON.stringify(body),
  });
} catch (e) {
  console.error(`channel queue request failed: ${String((e && e.message) || e)}`);
  process.exit(1);
}
const text = await res.text();
let data;
try { data = JSON.parse(text || '{}'); } catch { data = { raw: text }; }
if (!res.ok) { console.error(JSON.stringify(data)); process.exit(1); }
console.log(JSON.stringify(data));
