import fs from 'node:fs';
import path from 'node:path';

const VERSION = 2;

export function localDayKey(ts) {
  const n = Number(ts) || 0;
  if (n <= 0) return '';
  const d = new Date(n);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const monthOf = (day) => String(day || '').slice(0, 7);

// 会话键：优先 sessionId，回落到 tabName；都空归「无会话」（key=''）。
const sessionKeyOf = (sessionId, tabName) => String(sessionId || '').trim() || String(tabName || '').trim();

export function createInputStats({ file, logger = console } = {}) {
  let data = { version: VERSION, seeded: false, users: {} };
  try {
    if (file && fs.existsSync(file)) {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && typeof j === 'object' && j.users && typeof j.users === 'object') {
        data = { version: VERSION, seeded: !!j.seeded, users: j.users };
      }
    }
  } catch (e) {
    logger?.warn?.('input stats load failed', (e && e.message) || e);
  }

  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      logger?.warn?.('input stats save failed', (e && e.message) || e);
    }
  }

  function ensureUser(userId, userName) {
    const id = String(userId || '');
    if (!data.users[id]) data.users[id] = { name: '', days: {}, sessions: {} };
    const u = data.users[id];
    if (!u.days || typeof u.days !== 'object') u.days = {};
    if (!u.sessions || typeof u.sessions !== 'object') u.sessions = {};
    if (userName && !u.name) u.name = String(userName);
    return u;
  }

  function ensureSession(u, sessionId, tabName, projectId) {
    const key = sessionKeyOf(sessionId, tabName);
    if (!u.sessions[key]) {
      u.sessions[key] = { sessionId: String(sessionId || ''), tabName: String(tabName || ''), projectId: String(projectId || ''), days: {} };
    }
    const s = u.sessions[key];
    if (tabName && !s.tabName) s.tabName = String(tabName);
    if (projectId && !s.projectId) s.projectId = String(projectId);
    if (!s.days || typeof s.days !== 'object') s.days = {};
    return s;
  }

  // 只累加「用户×天」总计（历史 seed 用，不产生会话维度）。
  function bumpDay(userId, userName, day, messages, chars) {
    if (!day) return;
    const u = ensureUser(userId, userName);
    if (!u.days[day]) u.days[day] = { messages: 0, chars: 0 };
    const d = u.days[day];
    d.messages = (Number(d.messages) || 0) + messages;
    d.chars = (Number(d.chars) || 0) + chars;
  }

  // 同时累加「用户×天×会话」明细（实时输入用）。
  function bumpSession(userId, userName, day, messages, chars, sessionId, tabName, projectId) {
    if (!day) return;
    const u = ensureUser(userId, userName);
    const s = ensureSession(u, sessionId, tabName, projectId);
    if (!s.days[day]) s.days[day] = { messages: 0, chars: 0 };
    const d = s.days[day];
    d.messages = (Number(d.messages) || 0) + messages;
    d.chars = (Number(d.chars) || 0) + chars;
  }

  function bump(userId, userName, day, messages, chars, sessionId, tabName, projectId) {
    bumpDay(userId, userName, day, messages, chars);
    bumpSession(userId, userName, day, messages, chars, sessionId, tabName, projectId);
  }

  function eachEvent(events, fn) {
    let changed = false;
    for (const ev of events || []) {
      if (!ev || typeof ev !== 'object') continue;
      fn(ev);
      changed = true;
    }
    return changed;
  }

  return {
    seeded: () => !!data.seeded,
    record({ userId = '', userName = '', ts = Date.now(), chars = 0, sessionId = '', tabName = '', projectId = '' } = {}) {
      const day = localDayKey(ts) || localDayKey(Date.now());
      const n = Math.max(0, Math.round(Number(chars) || 0));
      bump(userId, userName, day, 1, n, sessionId, tabName, projectId);
      save();
    },
    recordMany({ userId = '', userName = '', projectId = '', events = [] } = {}) {
      const changed = eachEvent(events, (ev) => {
        const day = localDayKey(Number(ev.ts) || Date.now());
        const n = Math.max(0, Math.round(Number(ev.chars) || 0));
        bump(userId, userName, day, 1, n, ev.sessionId, ev.tabName, ev.projectId || projectId);
      });
      if (changed) save();
    },
    seed(days = []) {
      if (data.seeded) return;
      for (const d of days || []) {
        if (!d || !d.day) continue;
        bumpDay(d.userId, d.userName, d.day, Math.max(0, Math.round(Number(d.messages) || 0)), Math.max(0, Math.round(Number(d.chars) || 0)));
      }
      data.seeded = true;
      save();
    },
    summary() {
      const users = [];
      const days = [];
      const months = new Map();
      const sessionDays = [];
      let totalMessages = 0;
      let totalChars = 0;
      for (const [userId, u] of Object.entries(data.users || {})) {
        let um = 0;
        let uc = 0;
        const name = String(u?.name || '');
        for (const [day, d] of Object.entries(u?.days || {})) {
          const m = Number(d?.messages) || 0;
          const c = Number(d?.chars) || 0;
          if (!m && !c) continue;
          um += m;
          uc += c;
          days.push({ userId, userName: name, day, messages: m, chars: c });
          const mk = monthOf(day);
          if (!mk) continue;
          const key = `${userId}\u0000${mk}`;
          if (!months.has(key)) months.set(key, { userId, userName: name, month: mk, messages: 0, chars: 0 });
          const mo = months.get(key);
          mo.messages += m;
          mo.chars += c;
        }
        for (const s of Object.values(u?.sessions || {})) {
          const sessionId = String(s?.sessionId || '');
          const tabName = String(s?.tabName || '');
          const projectId = String(s?.projectId || '');
          for (const [day, d] of Object.entries(s?.days || {})) {
            const m = Number(d?.messages) || 0;
            const c = Number(d?.chars) || 0;
            if (!m && !c) continue;
            sessionDays.push({ userId, userName: name, day, sessionId, tabName, projectId, messages: m, chars: c });
          }
        }
        if (!um && !uc) continue;
        users.push({ userId, userName: name, messages: um, chars: uc, sessions: 0, firstTs: 0, lastTs: 0 });
        totalMessages += um;
        totalChars += uc;
      }
      days.sort((a, b) => a.day.localeCompare(b.day));
      sessionDays.sort((a, b) => b.day.localeCompare(a.day) || b.messages - a.messages || a.userName.localeCompare(b.userName));
      return {
        users,
        days,
        months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
        sessionDays,
        totals: { messages: totalMessages, chars: totalChars, users: users.length },
      };
    },
  };
}
