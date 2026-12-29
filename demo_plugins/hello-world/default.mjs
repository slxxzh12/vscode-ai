import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export default async function handle(ctx) {
  const db = new DatabaseSync(path.join(ctx.dataDir, 'visits.db'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user TEXT, employee_id TEXT, greeting TEXT)');
    const cols = db.prepare('PRAGMA table_info(visits)').all().map((c) => String(c.name || ''));
    if (!cols.includes('employee_id')) db.exec("ALTER TABLE visits ADD COLUMN employee_id TEXT DEFAULT ''");
    if (!cols.includes('greeting')) db.exec("ALTER TABLE visits ADD COLUMN greeting TEXT DEFAULT ''");

    const at = new Date().toISOString();
    const user = String(ctx.user?.username || ctx.user?.employeeId || 'anonymous');
    const employeeId = String(ctx.user?.employeeId || '').trim();
    const greeting = String(ctx.body?.greeting ?? '').trim();
    if (greeting) {
      db.prepare('INSERT INTO visits (at, user, employee_id, greeting) VALUES (?, ?, ?, ?)').run(at, user, employeeId, greeting);
    }

    const asked = [...new Set(String(ctx.body?.employeeIds ?? '')
      .split(/[\s,，;；]+/)
      .map((s) => s.trim())
      .filter(Boolean))];
    if (!asked.length) return { total: 0, employeeIds: [], items: [] };
    const marks = asked.map(() => '?').join(',');
    const items = db.prepare(
      `SELECT id, at, user, employee_id AS employeeId, greeting FROM visits WHERE lower(employee_id) IN (${marks}) OR lower(user) IN (${marks}) ORDER BY id DESC`,
    ).all(...asked.map((s) => s.toLowerCase()), ...asked.map((s) => s.toLowerCase()));
    return { total: items.length, employeeIds: asked, items };
  } finally {
    db.close();
  }
}
