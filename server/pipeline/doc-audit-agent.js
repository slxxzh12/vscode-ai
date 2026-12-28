// 文档梳理（audit / audit-write）报告解析与规范化。

export const DOC_AUDIT_WF_NAME = 'code_pipeline_audit';
export const DOC_AUDIT_WRITE_WF_NAME = 'code_pipeline_audit_write';

function stripAnsi(s) {
  return String(s == null ? '' : s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

export function pickJsonObject(text) {
  const s = stripAnsi(text).trim();
  if (!s) return null;
  const tryParse = (c) => {
    try {
      const o = JSON.parse(c);
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch { return null; }
  };
  const direct = tryParse(s);
  if (direct) return direct;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    const f = tryParse(fence[1].trim());
    if (f) return f;
  }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const o = tryParse(s.slice(start, end + 1));
    if (o) return o;
  }
  // 扫描所有成对花括号，取最后一个可解析对象（容忍前后日志）
  let best = null;
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < s.length; j++) {
      const ch = s[j];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const o = tryParse(s.slice(i, j + 1));
          if (o) best = o;
          break;
        }
      }
    }
  }
  return best;
}

function strList(list) {
  return Array.isArray(list) ? list.map((x) => String(x == null ? '' : x).trim()).filter(Boolean) : [];
}

export function normalizeAuditReport(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const hasShape = ['summary', 'docsIssues', 'utils', 'reuseGuidelines', 'proposedChanges']
    .some((k) => Object.prototype.hasOwnProperty.call(raw, k));
  if (!hasShape) return null;
  const docsIssues = Array.isArray(raw.docsIssues) ? raw.docsIssues.filter((x) => x && typeof x === 'object').map((x) => ({
    doc: String(x.doc || ''), issue: String(x.issue || ''), suggestion: String(x.suggestion || ''),
  })) : [];
  const utils = Array.isArray(raw.utils) ? raw.utils.filter((x) => x && typeof x === 'object').map((x) => ({
    path: String(x.path || ''), purpose: String(x.purpose || ''),
  })).filter((x) => x.path || x.purpose) : [];
  const proposedChanges = Array.isArray(raw.proposedChanges) ? raw.proposedChanges.filter((x) => x && typeof x === 'object').map((x) => ({
    file: String(x.file || ''), reason: String(x.reason || ''),
  })).filter((x) => x.file) : [];
  return {
    summary: String(raw.summary || '').trim(),
    docsIssues,
    utils,
    reuseGuidelines: strList(raw.reuseGuidelines),
    proposedChanges,
  };
}

export function parseAuditReport(text) {
  return normalizeAuditReport(pickJsonObject(text));
}

export function parseAuditWriteResult(text) {
  const o = pickJsonObject(text);
  if (!o) return null;
  const hasShape = ['ok', 'summary', 'updatedFiles'].some((k) => Object.prototype.hasOwnProperty.call(o, k));
  if (!hasShape) return null;
  return {
    ok: o.ok !== false,
    summary: String(o.summary || '').trim(),
    updatedFiles: strList(o.updatedFiles),
  };
}
