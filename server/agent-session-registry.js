import fs from 'node:fs';
import path from 'node:path';

// 自己记录启动过的 Agent 会话元数据（agentId / cwd / env / 名称），恢复时优先查这里，
// 查不到再去各 Agent 自己的会话库找；找到后回写，避免长期依赖 Agent 内部存储格式。
const MAX_RECORDS = 500;

export function createAgentSessionRegistry({ file, logger = console } = {}) {
  function read() {
    try {
      if (!file || !fs.existsSync(file)) return { records: {} };
      const data = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
      return { records: data && typeof data.records === 'object' && data.records ? data.records : {} };
    } catch (e) {
      logger?.warn?.('agent session registry load failed', (e && e.message) || e);
      return { records: {} };
    }
  }

  function prune(records) {
    const entries = Object.entries(records || {});
    if (entries.length <= MAX_RECORDS) return records;
    entries.sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0));
    return Object.fromEntries(entries.slice(0, MAX_RECORDS));
  }

  function write(data) {
    if (!file) return;
    const records = prune(data && data.records ? data.records : {});
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ records }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      logger?.warn?.('agent session registry save failed', (e && e.message) || e);
    }
  }

  function merge(key, entry) {
    const data = read();
    data.records[key] = { ...(data.records[key] || {}), ...entry, updatedAt: Date.now() };
    write(data);
    return data.records[key];
  }

  function jobKey(jobId) { return `job:${String(jobId || '')}`; }

  // 启动时记录：还没有 agentSessionId，先用 jobId 暂存。
  function recordLaunch(entry = {}) {
    const key = entry.agentSessionId ? String(entry.agentSessionId) : jobKey(entry.jobId);
    if (key === 'job:') return null;
    return merge(key, entry);
  }

  // 已知 agentSessionId（启动时生成/后来发现/其他渠道解析）时按会话 ID 落账。
  function recordSession(agentSessionId, entry = {}) {
    const sid = String(agentSessionId || '').trim();
    if (!sid) return null;
    const data = read();
    if (entry.jobId) {
      const oldKey = jobKey(entry.jobId);
      const prev = data.records[oldKey];
      if (prev) { data.records[sid] = { ...prev, ...entry, agentSessionId: sid, updatedAt: Date.now() }; delete data.records[oldKey]; write(data); return data.records[sid]; }
    }
    data.records[sid] = { ...(data.records[sid] || {}), ...entry, agentSessionId: sid, updatedAt: Date.now() };
    write(data);
    return data.records[sid];
  }

  function attachSession(jobId, agentSessionId, extra = {}) {
    return recordSession(agentSessionId, { ...extra, jobId, agentSessionId });
  }

  function findByJob(jobId) {
    const id = String(jobId || '').trim();
    if (!id) return null;
    const data = read();
    const pending = data.records[jobKey(id)];
    if (pending) return pending;
    for (const rec of Object.values(data.records)) {
      if (rec && rec.jobId === id && rec.agentSessionId) return rec;
    }
    return null;
  }

  function find(agentSessionId, { agentId = '' } = {}) {
    const sid = String(agentSessionId || '').trim();
    if (!sid) return null;
    const hit = read().records[sid];
    if (!hit) return null;
    if (agentId && hit.agentId && hit.agentId !== agentId) return null;
    return hit;
  }

  return { read, recordLaunch, recordSession, attachSession, find, findByJob };
}
