import fs from 'node:fs';
import path from 'node:path';

export function createAuditLog({ file, logger = console } = {}) {
  function record(entry = {}) {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), ...entry }) + '\n', 'utf8');
    } catch (e) {
      logger?.warn?.('audit write failed', (e && e.message) || e);
    }
  }
  function query({ actor = '', action = '', from = 0, to = 0, page = 1, pageSize = 20 } = {}) {
    let all = [];
    try {
      const raw = fs.readFileSync(file, 'utf8');
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { all.push(JSON.parse(line)); } catch { /* skip bad line */ }
      }
    } catch { all = []; }
    const af = String(actor || '').trim().toLowerCase();
    const xf = String(action || '').trim().toLowerCase();
    const f = Number(from) || 0;
    const tt = Number(to) || 0;
    const filtered = all.filter((e) => {
      const ts = Number(e && e.ts) || 0;
      if (f && ts < f) return false;
      if (tt && ts > tt) return false;
      if (xf && !String((e && e.action) || '').toLowerCase().includes(xf)) return false;
      if (af) {
        const a = (e && e.actor) || {};
        const hay = [a.employeeId, a.username, a.name].map((v) => String(v || '').toLowerCase());
        if (!hay.some((v) => v.includes(af))) return false;
      }
      return true;
    }).reverse();
    const ps = Math.min(200, Math.max(1, Math.trunc(Number(pageSize) || 20)));
    const pg = Math.max(1, Math.trunc(Number(page) || 1));
    return { logs: filtered.slice((pg - 1) * ps, pg * ps), total: filtered.length, page: pg, pageSize: ps };
  }
  return { file, record, query };
}
