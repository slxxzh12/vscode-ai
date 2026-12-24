export function parseSlashCommand(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('/')) return null;
  const m = raw.match(/^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const command = m[1].toLowerCase();
  const rest = String(m[2] || '').trim();
  return { command, rest, arg: rest.split(/\s+/)[0] || '' };
}

// 支持：/cron every 30m 提示词 | /cron every 30 minute 提示词 | /cron daily 09:30 提示词
export function parseCronSpec(rest) {
  const s = String(rest || '').trim();
  let m = s.match(/^every\s+(\d+)\s*(s|sec|second|m|min|minute|h|hour|d|day)?\s+([\s\S]+)$/i);
  if (m) {
    const n = Number(m[1]);
    const unitRaw = String(m[2] || 'm').toLowerCase();
    const unit = unitRaw.startsWith('s') ? 'second' : unitRaw.startsWith('m') ? 'minute' : unitRaw.startsWith('h') ? 'hour' : 'day';
    if (!(n > 0)) return { error: 'bad-schedule' };
    return { schedule: { mode: 'interval', interval: { every: n, unit } }, prompt: m[3].trim() };
  }
  m = s.match(/^daily\s+(\d{1,2}:\d{2})\s+([\s\S]+)$/i);
  if (m) {
    const t = m[1].length === 4 ? `0${m[1]}` : m[1];
    if (!/^\d{2}:\d{2}$/.test(t)) return { error: 'bad-schedule' };
    return { schedule: { mode: 'daily', daily: { at: t, weekdays: [] } }, prompt: m[2].trim() };
  }
  return { error: 'bad-schedule' };
}

// 支持：/workflow（列表）、/workflow run <名称|id>、/workflow status [jobId]；也兼容 /workflow <名称|id> 直接触发。
export function parseWorkflowCommand(rest) {
  const s = String(rest || '').trim();
  if (!s) return { action: 'list', query: '', jobId: '' };
  const m = s.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const head = String(m && m[1] || '').toLowerCase();
  const tail = String((m && m[2]) || '').trim();
  if (head === 'run' || head === 'start') return { action: 'run', query: tail, jobId: '' };
  if (head === 'status') return { action: 'status', query: '', jobId: tail };
  if (head === 'help') return { action: 'help', query: '', jobId: '' };
  return { action: 'run', query: s, jobId: '' };
}

export function splitMessageText(text, maxLen = 3500) {
  const s = String(text ?? '');
  if (!s) return [];
  const max = Math.max(200, Number(maxLen) || 3500);
  if (s.length <= max) return [s];
  const out = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(s.length, i + max);
    if (end < s.length) {
      const nl = s.lastIndexOf('\n', end);
      if (nl > i + Math.floor(max * 0.5)) end = nl + 1;
    }
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}
