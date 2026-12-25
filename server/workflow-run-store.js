import fs from 'node:fs';
import path from 'node:path';

// 工作流运行进度的持久化快照（按会话保存最近一次运行状态，供刷新/重连/重跑后还原底部步骤状态）。
export function compactRunSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return null;
  const steps = (Array.isArray(snap.steps) ? snap.steps : []).map((s) => {
    const out = {
      id: String(s.id || ''),
      stageId: String(s.stageId || ''),
      status: String(s.status || 'waiting'),
    };
    if (s.advance) out.advance = String(s.advance);
    if (s.type) out.type = String(s.type);
    if (Number.isFinite(s.startedAt)) out.startedAt = Number(s.startedAt);
    if (Number.isFinite(s.finishedAt)) out.finishedAt = Number(s.finishedAt);
    return out;
  });
  return {
    runId: String(snap.runId || ''),
    workflowId: String(snap.workflowId || ''),
    workflowName: String(snap.workflowName || ''),
    groupName: String(snap.groupName || ''),
    sessionId: String(snap.sessionId || ''),
    status: String(snap.status || ''),
    currentIndex: Number.isInteger(snap.currentIndex) ? snap.currentIndex : 0,
    steps,
    errorMessage: snap.errorMessage ? String(snap.errorMessage) : null,
    updatedAt: Number(snap.updatedAt) || Date.now(),
  };
}

export function createWorkflowRunStore({ file, logger = console, maxEntries = 50 } = {}) {
  let map = {};
  let loaded = false;

  function load() {
    if (loaded) return;
    loaded = true;
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) map = raw;
    } catch { map = {}; }
  }

  function flush() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(map), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      logger?.warn?.(`workflow run store save failed: ${(e && e.message) || e}`);
    }
  }

  function prune() {
    const keys = Object.keys(map);
    if (keys.length <= maxEntries) return;
    keys.sort((a, b) => (Number(map[a]?.updatedAt) || 0) - (Number(map[b]?.updatedAt) || 0));
    for (const k of keys.slice(0, keys.length - maxEntries)) delete map[k];
  }

  return {
    save(snap) {
      load();
      const c = compactRunSnapshot(snap);
      if (!c || !c.sessionId) return;
      map[c.sessionId] = c;
      prune();
      flush();
    },
    get(sessionId) {
      load();
      const k = String(sessionId || '');
      if (!k) return null;
      return map[k] || null;
    },
    clear(sessionId) {
      load();
      const k = String(sessionId || '');
      if (!k || !(k in map)) return;
      delete map[k];
      flush();
    },
    all() {
      load();
      return { ...map };
    },
  };
}
