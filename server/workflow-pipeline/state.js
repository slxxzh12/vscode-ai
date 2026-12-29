import fs from 'node:fs';
import path from 'node:path';

export const STATUSES = ['pending', 'running', 'success', 'failed'];

export function emptyState(solutionDir = '') {
  return { solutionDir, baseline: [], revs: {}, items: {}, lastScanAt: 0, lastScanHead: '', reviewMonitor: emptyReviewMonitor() };
}

function emptyReviewMonitor() {
  return { lastScanAt: 0, pending: 0, lastError: '' };
}

function normalizeItem(v) {
  const it = v && typeof v === 'object' ? v : {};
  return {
    status: STATUSES.includes(it.status) ? it.status : 'pending',
    attempts: Number.isFinite(it.attempts) ? it.attempts : 0,
    lastJobId: typeof it.lastJobId === 'string' ? it.lastJobId : null,
    branch: typeof it.branch === 'string' ? it.branch : null,
    commit: typeof it.commit === 'string' ? it.commit : null,
    error: typeof it.error === 'string' ? it.error : null,
    gateBlocked: it.gateBlocked === true,
    lastRunAt: Number.isFinite(it.lastRunAt) ? it.lastRunAt : null,
    finishedAt: Number.isFinite(it.finishedAt) ? it.finishedAt : null,
    prUrl: typeof it.prUrl === 'string' ? it.prUrl : null,
    mergeStatus: typeof it.mergeStatus === 'string' ? it.mergeStatus : null,
    mergeProvider: typeof it.mergeProvider === 'string' ? it.mergeProvider : null,
    docRev: typeof it.docRev === 'string' ? it.docRev : null,
    docAuthor: typeof it.docAuthor === 'string' ? it.docAuthor : null,
    reviewHandledIds: Array.isArray(it.reviewHandledIds) ? it.reviewHandledIds.map(String).filter(Boolean) : [],
    conflictHandledSha: typeof it.conflictHandledSha === 'string' ? it.conflictHandledSha : null,
    reviewConflict: it.reviewConflict === true,
    reviewFixJobId: typeof it.reviewFixJobId === 'string' ? it.reviewFixJobId : null,
    reviewFixKind: typeof it.reviewFixKind === 'string' ? it.reviewFixKind : null,
    reviewFixAt: Number.isFinite(it.reviewFixAt) ? it.reviewFixAt : null,
    reviewError: typeof it.reviewError === 'string' ? it.reviewError : null,
    reviewCheckedAt: Number.isFinite(it.reviewCheckedAt) ? it.reviewCheckedAt : null,
  };
}

export function normalizeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const items = {};
  if (src.items && typeof src.items === 'object') {
    for (const [us, it] of Object.entries(src.items)) items[us] = normalizeItem(it);
  }
  const revs = {};
  if (src.revs && typeof src.revs === 'object') {
    for (const [us, r] of Object.entries(src.revs)) if (typeof r === 'string') revs[us] = r;
  }
  const rm = src.reviewMonitor && typeof src.reviewMonitor === 'object' ? src.reviewMonitor : {};
  return {
    solutionDir: typeof src.solutionDir === 'string' ? src.solutionDir : '',
    baseline: Array.isArray(src.baseline) ? src.baseline.filter((x) => typeof x === 'string') : [],
    revs, items,
    lastScanAt: Number.isFinite(src.lastScanAt) ? src.lastScanAt : 0,
    lastScanHead: typeof src.lastScanHead === 'string' ? src.lastScanHead : '',
    reviewMonitor: {
      lastScanAt: Number.isFinite(rm.lastScanAt) ? rm.lastScanAt : 0,
      pending: Number.isFinite(rm.pending) ? rm.pending : 0,
      lastError: typeof rm.lastError === 'string' ? rm.lastError : '',
    },
  };
}

export function createStateStore({ file, logger = console } = {}) {
  function read() {
    try {
      if (!file || !fs.existsSync(file)) return emptyState();
      return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      logger?.warn?.('workflow-pipeline state load failed', (e && e.message) || e);
      return emptyState();
    }
  }
  function write(state) {
    const next = normalizeState(state);
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    }
    return next;
  }
  return { read, write };
}

export function resetBaseline(solutionDir, current) {
  return { solutionDir, baseline: [...current], revs: {}, items: {}, lastScanAt: 0, lastScanHead: '', reviewMonitor: emptyReviewMonitor() };
}

export function selectPending(state, current, revs = null) {
  const base = new Set(state.baseline || []);
  const revsMap = revs && typeof revs === 'object' ? revs : null;
  if (revsMap) {
    for (const us of current) {
      if (base.has(us) && state.revs[us] === undefined) state.revs[us] = String(revsMap[us] || '');
    }
  }
  for (const us of current) {
    const rev = revsMap ? String(revsMap[us] || '') : '';
    const prev = state.revs[us];
    const changed = !!(revsMap && rev && prev !== undefined && rev !== prev);
    if (base.has(us)) {
      if (!changed) continue;
      if (!state.items[us]) state.items[us] = normalizeItem({ status: 'pending' });
      else if (state.items[us].status !== 'running') state.items[us].status = 'pending';
      continue;
    }
    if (!state.items[us]) state.items[us] = normalizeItem({ status: 'pending' });
    else if (changed && state.items[us].status !== 'running') state.items[us].status = 'pending';
  }
  return current.filter((us) => state.items[us]?.status === 'pending');
}

export function markInterrupted(state) {
  for (const it of Object.values(state.items || {})) {
    if (it.status !== 'running') continue;
    it.status = 'failed';
    it.error = 'interrupted';
  }
}
