import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFAULT_POLL_SEC = 60;
const MAX_RECORDS = 100;
const MAX_SEEN = 500;

function clampPollSec(raw) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_POLL_SEC;
  return Math.min(86400, Math.max(10, n));
}

function ruleIdOf(repoDir, branch) {
  const key = `${String(repoDir || '').trim().toLowerCase()}|${String(branch || '').trim().toLowerCase()}`;
  return `rm_${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;
}

export function normalizeRule(raw, { existing = null, now = Date.now } = {}) {
  const repoDir = String(raw?.repoDir ?? existing?.repoDir ?? '').trim();
  const branch = String(raw?.branch ?? existing?.branch ?? '').trim() || 'master';
  const checksRaw = raw?.checks && typeof raw.checks === 'object' ? raw.checks : {};
  const prevChecks = existing?.checks && typeof existing.checks === 'object' ? existing.checks : {};
  const checks = {
    comments: (checksRaw.comments ?? prevChecks.comments ?? true) !== false,
    conflict: (checksRaw.conflict ?? prevChecks.conflict ?? true) !== false,
    review: (checksRaw.review ?? prevChecks.review ?? true) !== false,
  };
  const at = typeof now === 'function' ? now() : now;
  const id = existing?.id || String(raw?.id || '').trim() || ruleIdOf(repoDir, branch);
  const name = String(raw?.name ?? existing?.name ?? '').trim();
  return {
    id,
    name,
    repoDir,
    branch,
    enabled: (raw?.enabled ?? existing?.enabled ?? true) !== false,
    pollSec: clampPollSec(raw?.pollSec ?? existing?.pollSec ?? DEFAULT_POLL_SEC),
    checks,
    reviewAgent: String(raw?.reviewAgent ?? existing?.reviewAgent ?? '').trim(),
    fixAgent: String(raw?.fixAgent ?? existing?.fixAgent ?? '').trim(),
    createdAt: Number(existing?.createdAt) || at,
    updatedAt: at,
  };
}

function defaultState() {
  return {
    lastScanAt: 0,
    lastError: '',
    seenMerged: [],
    handledComments: {},
    handledConflicts: {},
    records: [],
  };
}

function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const seenMerged = Array.isArray(raw.seenMerged) ? raw.seenMerged.map(String).filter(Boolean).slice(0, MAX_SEEN) : [];
  const handledComments = {};
  if (raw.handledComments && typeof raw.handledComments === 'object') {
    for (const [k, v] of Object.entries(raw.handledComments)) {
      if (!Array.isArray(v)) continue;
      const ids = Array.from(new Set(v.map(String).filter(Boolean))).slice(-MAX_SEEN);
      if (ids.length) handledComments[String(k)] = ids;
    }
  }
  const handledConflicts = {};
  if (raw.handledConflicts && typeof raw.handledConflicts === 'object') {
    for (const [k, v] of Object.entries(raw.handledConflicts)) {
      const s = String(v || '').trim();
      if (s) handledConflicts[String(k)] = s;
    }
  }
  const records = Array.isArray(raw.records)
    ? raw.records.filter((x) => x && typeof x === 'object').slice(0, MAX_RECORDS)
    : [];
  return {
    lastScanAt: Number(raw.lastScanAt) || 0,
    lastError: String(raw.lastError || '').slice(0, 800),
    seenMerged,
    handledComments,
    handledConflicts,
    records,
  };
}

export function createReviewMergeStore({ dir, logger = console, now = Date.now } = {}) {
  const rulesFile = path.join(dir, 'rules.json');
  const stateDir = path.join(dir, 'state');

  function readRules() {
    try {
      if (!fs.existsSync(rulesFile)) return [];
      const raw = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
      const list = Array.isArray(raw?.rules) ? raw.rules : [];
      return list.filter((x) => x && typeof x === 'object').map((x) => normalizeRule(x, { now }));
    } catch (e) {
      logger?.warn?.('review-merge rules load failed', (e && e.message) || e);
      return [];
    }
  }

  function writeRules(rules) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${rulesFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ rules }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, rulesFile);
  }

  function listRules() {
    return readRules();
  }

  function getRule(id) {
    return readRules().find((r) => r.id === String(id || '')) || null;
  }

  function saveRule(input) {
    const rules = readRules();
    const rawId = String(input?.id || '').trim();
    const idx = rawId ? rules.findIndex((r) => r.id === rawId) : -1;
    const existing = idx >= 0 ? rules[idx] : null;
    const repoDir = String(input?.repoDir ?? existing?.repoDir ?? '').trim();
    const branch = String(input?.branch ?? existing?.branch ?? '').trim() || 'master';
    if (!repoDir) return { error: 'bad-repo-dir' };
    const dupIdx = rules.findIndex((r) => r.repoDir.toLowerCase() === repoDir.toLowerCase() && r.branch.toLowerCase() === branch.toLowerCase());
    if (dupIdx >= 0 && dupIdx !== idx) return { error: 'duplicate-rule' };
    if (rawId && idx < 0) return { error: 'not-found' };
    const rule = normalizeRule(input, { existing, now });
    if (!rawId) rule.id = ruleIdOf(repoDir, branch);
    const dup = rules.findIndex((r) => r.id === rule.id);
    if (dup >= 0 && dup !== idx) return { error: 'duplicate-rule' };
    if (idx >= 0) rules[idx] = rule; else rules.push(rule);
    writeRules(rules);
    return { rule };
  }

  function removeRule(id) {
    const key = String(id || '');
    const rules = readRules();
    const next = rules.filter((r) => r.id !== key);
    if (next.length === rules.length) return { error: 'not-found' };
    writeRules(next);
    try { fs.rmSync(path.join(stateDir, `${key}.json`), { force: true }); } catch { /* ignore */ }
    return { ok: true };
  }

  function stateFile(id) {
    return path.join(stateDir, `${String(id || '').replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  }

  function readState(id) {
    try {
      const file = stateFile(id);
      if (!fs.existsSync(file)) return defaultState();
      return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch { return defaultState(); }
  }

  function writeState(id, state) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      const file = stateFile(id);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(normalizeState(state), null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      logger?.warn?.('review-merge state save failed', (e && e.message) || e);
    }
    return normalizeState(state);
  }

  return { listRules, getRule, saveRule, removeRule, readState, writeState };
}

export function pushRecord(state, record) {
  const list = Array.isArray(state.records) ? state.records : [];
  list.unshift(record);
  state.records = list.slice(0, MAX_RECORDS);
  return state;
}

export function markSeen(list, key) {
  if (!key) return list;
  if (list.includes(key)) return list;
  return [...list, key].slice(-MAX_SEEN);
}
