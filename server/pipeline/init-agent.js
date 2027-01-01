function stripAnsi(s) {
  return String(s == null ? '' : s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function pickArray(data) {
  if (Array.isArray(data)) return data.filter((x) => typeof x === 'string');
  if (data && typeof data === 'object') {
    for (const key of ['urls', 'repos', 'repositories']) {
      if (Array.isArray(data[key])) return data[key].filter((x) => typeof x === 'string');
    }
  }
  return [];
}

function parseJsonArrayText(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  try { return pickArray(JSON.parse(s)); } catch { /* try next */ }
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try { return pickArray(JSON.parse(fence[1].trim())); } catch { /* try next */ }
  }
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try { return pickArray(JSON.parse(s.slice(start, end + 1))); } catch { /* ignore */ }
  }
  return [];
}

export function parseAgentRepoUrls(stdout) {
  const urls = parseJsonArrayText(stripAnsi(stdout));
  const out = [];
  const seen = new Set();
  for (const raw of urls) {
    const url = String(raw == null ? '' : raw).trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}
