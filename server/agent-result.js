import fs from 'node:fs';

// 解析 Agent 按约定写入的固定格式结果（JSON）。允许 ```json 代码块包裹。
export function parseAgentResult(raw) {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!text) return { present: true, valid: false, ok: null, data: null, error: 'empty' };
  let data;
  try { data = JSON.parse(text); } catch { return { present: true, valid: false, ok: null, data: null, error: 'invalid-json' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { present: true, valid: false, ok: null, data: null, error: 'invalid-json' };
  }
  const status = String(data.status ?? data.result ?? '').trim().toLowerCase();
  let ok = null;
  if (typeof data.ok === 'boolean') ok = data.ok;
  else if (typeof data.success === 'boolean') ok = data.success;
  else if (['success', 'ok', 'passed', 'pass', 'done', 'completed'].includes(status)) ok = true;
  else if (['failed', 'failure', 'fail', 'error'].includes(status)) ok = false;
  return {
    present: true,
    valid: ok !== null,
    ok,
    data,
    ...(ok === null ? { error: 'invalid-status' } : {}),
  };
}

export function readAgentResult(file) {
  if (!file) return { present: false, valid: false, ok: null, data: null };
  try {
    return parseAgentResult(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return { present: false, valid: false, ok: null, data: null };
    return { present: true, valid: false, ok: null, data: null, error: 'read-failed' };
  }
}

export function agentResultError(res, fallback = 'agent-result-failed') {
  const d = res && res.data && typeof res.data === 'object' ? res.data : {};
  const err = String(d.error || d.summary || d.message || '').trim();
  if (err) return err;
  if (!res || !res.valid) return `agent-result-invalid: ${(res && res.error) || 'invalid'}`;
  return fallback;
}
