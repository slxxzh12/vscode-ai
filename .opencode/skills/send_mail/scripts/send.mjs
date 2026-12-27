// 在消息接入会话里通过接口给当前用户发送邮件/文件（标题 + 正文 + 本地附件路径）。
// 环境变量由黑洞软件注入：DEVFLOW_CHANNELS_API / DEVFLOW_CHANNEL_TOKEN。
// 用法：
//   node send.mjs --title "分析报告" --body "详见附件" --attachment report.pdf
//   node send.mjs --title "周报" --body-file report.md --attachment chart.png --attachment data.xlsx
import fs from 'node:fs';
import path from 'node:path';

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] !== undefined && !String(process.argv[i + 1]).startsWith('--') ? process.argv[i + 1] : def;
}
function argValues(name) {
  const out = [];
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] !== '--' + name) continue;
    const v = process.argv[i + 1];
    if (v !== undefined && !String(v).startsWith('--')) out.push(String(v));
  }
  return out;
}

const base = String(arg('base') || process.env.DEVFLOW_CHANNELS_API || '').replace(/\/+$/, '');
const token = String(arg('token') || process.env.DEVFLOW_CHANNEL_TOKEN || '').trim();
if (!base || !token) {
  console.error('missing channel context: DEVFLOW_CHANNELS_API / DEVFLOW_CHANNEL_TOKEN');
  process.exit(2);
}

const title = String(arg('title') || arg('subject') || '').trim();
let body = '';
const bodyFile = arg('body-file');
if (bodyFile) {
  try { body = fs.readFileSync(path.resolve(process.cwd(), bodyFile), 'utf8'); }
  catch (e) { console.error(`failed to read body-file: ${String((e && e.message) || e)}`); process.exit(2); }
} else {
  body = String(arg('body') || arg('text') || '');
}

const rawAttachments = [];
for (const a of argValues('attachment')) rawAttachments.push(a);
for (const a of argValues('attachments')) {
  const s = String(a || '').trim();
  if (!s) continue;
  if (s.startsWith('[')) {
    try {
      const list = JSON.parse(s);
      if (Array.isArray(list)) for (const x of list) if (x != null && String(x).trim()) rawAttachments.push(String(x));
    } catch { console.error('invalid --attachments JSON array'); process.exit(2); }
  } else {
    rawAttachments.push(s);
  }
}

const attachments = [];
const seen = new Set();
for (const raw of rawAttachments) {
  const abs = path.resolve(process.cwd(), String(raw || '').trim());
  if (seen.has(abs)) continue;
  let stat = null;
  try { stat = fs.statSync(abs); } catch { stat = null; }
  if (!stat || !stat.isFile()) {
    console.error(`attachment not found or not a file: ${abs}`);
    process.exit(2);
  }
  seen.add(abs);
  attachments.push(abs);
}

if (!title && !String(body || '').trim() && !attachments.length) {
  console.error('empty message: provide --title, --body/--body-file or --attachment');
  process.exit(2);
}

let res;
try {
  res = await fetch(`${base}/api/channels/agent/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DF-Channel-Token': token },
    body: JSON.stringify({ title, body, attachments }),
  });
} catch (e) {
  console.error(`send-mail request failed: ${String((e && e.message) || e)}`);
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
