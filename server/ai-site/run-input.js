// 解析 AI 站点运行请求里的 file 字段：客户端以 JSON 传 files[字段] = { name, data(base64) }。
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function decodeBase64(raw) {
  const s = String(raw || '').trim();
  if (!s) return Buffer.alloc(0);
  const body = s.startsWith('data:') && s.includes(',') ? s.slice(s.indexOf(',') + 1) : s;
  try { return Buffer.from(body, 'base64'); } catch { return Buffer.alloc(0); }
}

export function cleanRunPayload(plugin, body = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const rawValues = b.values && typeof b.values === 'object' && !Array.isArray(b.values) ? b.values : {};
  const rawFiles = b.files && typeof b.files === 'object' && !Array.isArray(b.files) ? b.files : {};
  const fields = Array.isArray(plugin?.fields) ? plugin.fields : [];
  const fileKeys = new Set(fields.filter((f) => f.type === 'file').map((f) => f.key));
  const files = [];
  let total = 0;
  for (const key of fileKeys) {
    const it = rawFiles[key];
    if (!it || typeof it !== 'object') continue;
    const buf = decodeBase64(it.data);
    if (!buf.length) continue;
    if (buf.length > MAX_FILE_BYTES) return { error: 'file-too-large' };
    total += buf.length;
    if (total > MAX_TOTAL_BYTES) return { error: 'file-too-large' };
    files.push({ field: key, name: String(it.name || key), buffer: buf });
  }
  const allowed = new Set(fields.map((f) => f.key));
  const values = {};
  for (const k of Object.keys(rawValues)) {
    if (fileKeys.has(k)) continue;
    if (!allowed.size || allowed.has(k)) values[k] = String(rawValues[k] ?? '');
  }
  const hasFile = (key) => files.some((f) => f.field === key);
  const missing = fields.filter((f) => f.required && (f.type === 'file' ? !hasFile(f.key) : !String(values[f.key] ?? '').trim()));
  return { values, files, missing };
}
