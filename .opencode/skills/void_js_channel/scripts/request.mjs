// 通过本机 JS 接口通道向默认 Agent 发送指令，打印固定 JSON 结果。
// 用法：
//   node request.mjs --text "当前工作目录是什么？"
//   node request.mjs --prompt-file question.md --conversation-id my-conv --base http://127.0.0.1:33333
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}

const here = path.dirname(fileURLToPath(import.meta.url));

function defaultBase() {
  const envBase = String(process.env.DEVFLOW_CHANNELS_API || process.env.DEVFLOW_JS_CHANNEL_BASE || '').trim();
  if (envBase) return envBase;
  try {
    const appRoot = path.resolve(here, '../../../..');
    const portFile = path.join(appRoot, 'data', 'port.txt');
    if (fs.existsSync(portFile)) {
      const port = fs.readFileSync(portFile, 'utf8').trim();
      if (/^\d+$/.test(port)) return `http://127.0.0.1:${port}`;
    }
  } catch { /* ignore */ }
  const port = String(process.env.DEVFLOW_PORT || '').trim() || '22222';
  return `http://127.0.0.1:${port}`;
}

const base = String(arg('base') || defaultBase()).replace(/\/+$/, '');
const promptFile = arg('prompt-file');
let text = arg('text') || arg('prompt');
if (promptFile) text = fs.readFileSync(promptFile, 'utf8');
text = String(text || '').trim();
if (!text) {
  console.log(JSON.stringify({ status: 'failed', reply: 'text required' }));
  process.exit(2);
}
const userId = String(arg('user-id') || 'js-local').trim() || 'js-local';
const conversationId = String(arg('conversation-id') || 'js-default').trim() || 'js-default';
const timeoutMs = Number(arg('timeout-ms')) > 0 ? Number(arg('timeout-ms')) : 30 * 60 * 1000;

let res;
try {
  res = await fetch(`${base}/api/channels/js/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, userId, conversationId }),
    signal: AbortSignal.timeout(timeoutMs),
  });
} catch (e) {
  console.log(JSON.stringify({ status: 'failed', reply: String((e && e.message) || e) }));
  process.exit(1);
}
const raw = await res.text();
let data;
try { data = JSON.parse(raw || '{}'); } catch { data = { status: 'failed', reply: raw }; }
const out = { status: data?.status === 'ok' ? 'ok' : 'failed', reply: String(data?.reply ?? '') };
console.log(JSON.stringify(out));
if (!res.ok || out.status !== 'ok') process.exit(1);
