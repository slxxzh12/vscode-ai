import { JOB_COLUMNS } from './schema.js';
import { classifyPeriod } from '@devflow/shared/peak-window';
import { SCHED_URGENT_MIN_WEIGHT } from '@devflow/shared/scheduler';

const JOB_FIELDS = new Set(JOB_COLUMNS);
const WORK_FIELDS = new Set(['id', 'hostport', 'status', 'lastUpdateTime', 'partitionIds', 'role', 'version', 'topic']);

function pick(obj, fields) {
  const out = {};
  for (const k of fields) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function buildJobWhere({ topic = null, jobId = null, taskIds = null, status = null, partitionId = null, groupName = null, traceId = null, category = null, from = null, to = null, methodName = null, pipeline = false } = {}) {
  const where = [];
  const params = [];
  if (topic) { where.push('topic=?'); params.push(topic); }
  if (jobId) { where.push('jobId=?'); params.push(String(jobId)); }
  if (groupName) { where.push('groupName=?'); params.push(groupName); }
  if (methodName) { where.push('methodName=?'); params.push(String(methodName)); }
  if (pipeline) { where.push('(methodName=? OR groupName=?)'); params.push('codegen', 'pipeline'); }
  if (traceId) { where.push('traceId=?'); params.push(traceId); }
  if (category) { where.push('category=?'); params.push(category); }
  if (from !== null && from !== undefined) { where.push('createTime>=?'); params.push(Number(from)); }
  if (to !== null && to !== undefined) { where.push('createTime<=?'); params.push(Number(to)); }
  if (taskIds && taskIds.length) {
    where.push(`taskId IN (${taskIds.map(() => '?').join(',')})`);
    params.push(...taskIds);
  }
  if (status !== null && status !== undefined) {
    const arr = Array.isArray(status) ? status : [status];
    where.push(`status IN (${arr.map(() => '?').join(',')})`);
    params.push(...arr);
  }
  if (partitionId !== null && partitionId !== undefined) { where.push('partitionId=?'); params.push(partitionId); }
  return { where, params };
}

export function createRepository(driver, { classify = (ts) => classifyPeriod(ts) } = {}) {
  async function insertJob(job) {
    const row = pick(job, JOB_FIELDS);
    const cols = Object.keys(row);
    const sql = `INSERT INTO t_sched_job (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
    try {
      await driver.run(sql, cols.map((c) => row[c]));
      return { ok: true };
    } catch (e) {
      if (driver.isDuplicate(e)) return { error: 'unique-conflict' };
      throw e;
    }
  }

  async function updateJob(jobId, patch) {
    const row = pick(patch, JOB_FIELDS);
    const cols = Object.keys(row).filter((c) => c !== 'jobId');
    if (!cols.length) return { ok: true };
    const sql = `UPDATE t_sched_job SET ${cols.map((c) => `${c}=?`).join(',')} WHERE jobId=?`;
    try {
      const r = await driver.run(sql, [...cols.map((c) => row[c]), jobId]);
      return r.changes ? { ok: true } : { error: 'not-found' };
    } catch (e) {
      if (driver.isDuplicate(e)) return { error: 'unique-conflict' };
      throw e;
    }
  }

  async function getJob(jobId) {
    const rows = await driver.query('SELECT * FROM t_sched_job WHERE jobId=?', [jobId]);
    return rows[0] || null;
  }

  async function deleteJob(jobId) {
    const r = await driver.run('DELETE FROM t_sched_job WHERE jobId=?', [jobId]);
    return r.changes ? { ok: true } : { error: 'not-found' };
  }

  async function listJobs({ topic = null, jobId = null, taskIds = null, status = null, partitionId = null, groupName = null, traceId = null, category = null, from = null, to = null, methodName = null, pipeline = false, limit = 500, offset = 0 } = {}) {
    const { where, params } = buildJobWhere({ topic, jobId, taskIds, status, partitionId, groupName, traceId, category, from, to, methodName, pipeline });
    const sql = `SELECT * FROM t_sched_job ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY createTime DESC, jobId DESC LIMIT ? OFFSET ?`;
    params.push(Math.max(1, Math.min(5000, Number(limit) || 500)), Math.max(0, Number(offset) || 0));
    return driver.query(sql, params);
  }

  async function claim({ topic, partitionId, machineId, hostport, now }) {
    const category = classify(now);
    return driver.transaction(async (tx) => {
      const rows = await tx.query(
        `SELECT * FROM t_sched_job j
          WHERE j.topic=? AND j.partitionId=? AND j.status=0
            AND (j.onlyLocal=0 OR j.createMachineId=?)
            AND j.createTime<=?
            AND NOT EXISTS (
              SELECT 1 FROM t_sched_job r
              WHERE r.topic=j.topic AND r.traceId=j.traceId AND r.status=3
            )
            AND (
              j.maxRunPerServer IS NULL OR j.maxRunPerServer<=0 OR
              (SELECT COUNT(*) FROM t_sched_job r
                WHERE r.topic=j.topic AND r.status=3 AND r.workIP=? AND r.methodName=j.methodName) < j.maxRunPerServer
            )
          ORDER BY j.weight DESC, j.createTime ASC, j.lastUpdateTime ASC LIMIT 1`,
        [topic, partitionId, machineId, now, hostport],
      );
      const row = rows[0];
      if (!row) return null;
      const r = await tx.run(
        `UPDATE t_sched_job SET status=3, workIP=?, lastUpdateTime=?, startTime=?, category=?
          WHERE jobId=? AND status=0
            AND (maxRunPerServer IS NULL OR maxRunPerServer<=0 OR
              (SELECT c FROM (SELECT COUNT(*) AS c FROM t_sched_job r
                WHERE r.topic=? AND r.status=3 AND r.workIP=? AND r.methodName=?) lim) < maxRunPerServer)`,
        [hostport, now, now, category, row.jobId, topic, hostport, row.methodName],
      );
      if (!r.changes) return null;
      return { ...row, status: 3, workIP: hostport, lastUpdateTime: now, startTime: now, category };
    });
  }

  async function claimUrgent({ topic, machineId, hostport, now, minWeight }) {
    const category = classify(now);
    const threshold = (minWeight === null || minWeight === undefined || minWeight === '' || !Number.isFinite(Number(minWeight)))
      ? SCHED_URGENT_MIN_WEIGHT
      : Number(minWeight);
    return driver.transaction(async (tx) => {
      const rows = await tx.query(
        `SELECT * FROM t_sched_job j
          WHERE j.topic=? AND j.status=0
            AND j.weight>=?
            AND (j.onlyLocal=0 OR j.createMachineId=?)
            AND j.createTime<=?
            AND NOT EXISTS (
              SELECT 1 FROM t_sched_job r
              WHERE r.topic=j.topic AND r.traceId=j.traceId AND r.status=3
            )
            AND (
              j.maxRunPerServer IS NULL OR j.maxRunPerServer<=0 OR
              (SELECT COUNT(*) FROM t_sched_job r
                WHERE r.topic=j.topic AND r.status=3 AND r.workIP=? AND r.methodName=j.methodName) < j.maxRunPerServer
            )
          ORDER BY j.weight DESC, j.createTime ASC, j.lastUpdateTime ASC LIMIT 1`,
        [topic, threshold, machineId, now, hostport],
      );
      const row = rows[0];
      if (!row) return null;
      const r = await tx.run(
        `UPDATE t_sched_job SET status=3, workIP=?, lastUpdateTime=?, startTime=?, category=?
          WHERE jobId=? AND status=0
            AND (maxRunPerServer IS NULL OR maxRunPerServer<=0 OR
              (SELECT c FROM (SELECT COUNT(*) AS c FROM t_sched_job r
                WHERE r.topic=? AND r.status=3 AND r.workIP=? AND r.methodName=?) lim) < maxRunPerServer)`,
        [hostport, now, now, category, row.jobId, topic, hostport, row.methodName],
      );
      if (!r.changes) return null;
      return { ...row, status: 3, workIP: hostport, lastUpdateTime: now, startTime: now, category };
    });
  }

  async function summary(topic, filters = {}) {
    const out = { queued: 0, running: 0, pending: 0, success: 0, failed: 0, total: 0 };
    const { where, params } = buildJobWhere({ topic, ...filters });
    const rows = await driver.query(
      `SELECT status, COUNT(*) AS n FROM t_sched_job ${where.length ? `WHERE ${where.join(' AND ')}` : ''} GROUP BY status`,
      params,
    );
    const key = { 0: 'queued', 1: 'success', 2: 'failed', 3: 'running', 4: 'pending' };
    for (const r of rows) {
      out[key[r.status]] = Number(r.n);
      out.total += Number(r.n);
    }
    return out;
  }

  async function partitionStats(topic, count) {
    const rows = await driver.query('SELECT partitionId, status, COUNT(*) AS n FROM t_sched_job WHERE topic=? GROUP BY partitionId, status', [topic]);
    const out = Array.from({ length: count }, (_, id) => ({ id, queued: 0, running: 0, pending: 0 }));
    for (const r of rows) {
      const p = out[r.partitionId];
      if (!p) continue;
      if (r.status === 0) p.queued = Number(r.n);
      else if (r.status === 3) p.running = Number(r.n);
      else if (r.status === 4) p.pending = Number(r.n);
    }
    return out;
  }

  async function purgeTaskJobs(topic, taskId) {
    const r = await driver.run('DELETE FROM t_sched_job WHERE topic=? AND taskId=?', [topic, taskId]);
    return r.changes;
  }

  async function deleteFinished({ topic, partitionId = null }) {
    const params = [topic];
    let sql = 'DELETE FROM t_sched_job WHERE topic=? AND status IN (1,2)';
    if (partitionId !== null && partitionId !== undefined) { sql += ' AND partitionId=?'; params.push(partitionId); }
    const r = await driver.run(sql, params);
    return r.changes;
  }

  async function listExpiredRows({ topic, before, limit = 5000 }) {
    return driver.query(
      'SELECT jobId, taskId, paramStr FROM t_sched_job WHERE topic=? AND status IN (1,2) AND lastUpdateTime<? LIMIT ?',
      [topic, Number(before), Math.max(1, Math.min(5000, Number(limit) || 5000))],
    );
  }

  async function listExpiredByCleanTimeRows({ topic, now, limit = 5000 }) {
    return driver.query(
      'SELECT jobId, taskId, paramStr FROM t_sched_job WHERE topic=? AND status IN (1,2) AND cleanTime IS NOT NULL AND cleanTime>0 AND cleanTime<? LIMIT ?',
      [topic, Number(now), Math.max(1, Math.min(5000, Number(limit) || 5000))],
    );
  }

  async function deleteExpired({ topic, before }) {
    const r = await driver.run(
      'DELETE FROM t_sched_job WHERE topic=? AND status IN (1,2) AND lastUpdateTime<?',
      [topic, Number(before)],
    );
    return r.changes;
  }

  // 按作业自带的 cleanTime 清理：只删已结束（成功/失败）且到期（cleanTime<now）的作业。
  async function deleteExpiredByCleanTime({ topic, now }) {
    const r = await driver.run(
      'DELETE FROM t_sched_job WHERE topic=? AND status IN (1,2) AND cleanTime IS NOT NULL AND cleanTime>0 AND cleanTime<?',
      [topic, Number(now)],
    );
    return r.changes;
  }

  async function countFinished({ topic, before }) {
    const rows = await driver.query(
      'SELECT COUNT(*) AS n FROM t_sched_job WHERE topic=? AND status IN (1,2) AND lastUpdateTime<?',
      [topic, Number(before)],
    );
    return Number(rows[0] && rows[0].n) || 0;
  }

  async function rehash(topic, count, hashFn) {
    const rows = await driver.query('SELECT jobId, taskId, paramStr FROM t_sched_job WHERE topic=? AND status IN (0,4)', [topic]);
    let changed = 0;
    for (const r of rows) {
      if (!r.taskId) continue;
      let manual = null;
      try {
        const snap = JSON.parse(r.paramStr || '{}');
        const raw = snap && snap.task ? snap.task.partitionId : null;
        const p = Number(raw);
        if (raw !== null && raw !== undefined && raw !== '' && Number.isInteger(p) && p >= 0 && p < count) manual = p;
      } catch { /* 非 JSON 快照按哈希处理 */ }
      const next = manual === null ? hashFn(topic, r.taskId, count) : manual;
      await driver.run('UPDATE t_sched_job SET partitionId=? WHERE jobId=?', [next, r.jobId]);
      changed += 1;
    }
    return changed;
  }

  async function upsertWorker(w) {
    const row = pick(w, WORK_FIELDS);
    const cols = Object.keys(row);
    const sql = driver.dialect === 'mysql'
      ? `INSERT INTO t_work_status (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})
         ON DUPLICATE KEY UPDATE ${cols.filter((c) => c !== 'id').map((c) => `${c}=VALUES(${c})`).join(',')}`
      : `INSERT INTO t_work_status (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})
         ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c}=excluded.${c}`).join(',')}`;
    await driver.run(sql, cols.map((c) => row[c]));
  }

  async function listWorkers(topic) {
    return driver.query('SELECT * FROM t_work_status WHERE topic=? ORDER BY id', [topic]);
  }

  // 仅更新分区分配；心跳时间由该 worker 自己的 upsertWorker 刷新，避免替已死 worker 续命。
  async function setWorkerPartitions(id, partitionIds) {
    await driver.run('UPDATE t_work_status SET partitionIds=? WHERE id=?', [partitionIds, id]);
  }

  async function markStaleWorkers(topic, cutoff) {
    await driver.run('UPDATE t_work_status SET status=0 WHERE topic=? AND status=1 AND lastUpdateTime<?', [topic, cutoff]);
  }

  async function listStaleWorkers(topic, cutoff) {
    return driver.query('SELECT * FROM t_work_status WHERE topic=? AND status=1 AND lastUpdateTime<? ORDER BY id', [topic, Number(cutoff)]);
  }

  async function deleteWorker(id) {
    const r = await driver.run('DELETE FROM t_work_status WHERE id=?', [id]);
    return r.changes;
  }

  // 清理历史遗留的离线执行机行（status=0 且心跳已过期），在线行不受影响。
  async function deleteOfflineWorkers(topic, cutoff) {
    const r = await driver.run(
      'DELETE FROM t_work_status WHERE topic=? AND status=? AND lastUpdateTime<?',
      [topic, 0, Number(cutoff)],
    );
    return r.changes;
  }

  async function requeueRunningByWorker(topic, hostport, now = Date.now()) {
    const r = await driver.run(
      'UPDATE t_sched_job SET status=0, activeKey=uniqueKey, workIP=NULL, startTime=NULL, lastUpdateTime=? WHERE topic=? AND status=3 AND workIP=?',
      [Number(now), topic, hostport],
    );
    return r.changes;
  }

  async function getLeader(k) {
    const rows = await driver.query('SELECT * FROM t_sched_leader WHERE k=?', [k]);
    return rows[0] || null;
  }

  async function renewLeader(k, leaderId, hostport, now, expireAt) {
    const r = await driver.run(
      'UPDATE t_sched_leader SET hostport=?, lastHeartbeat=?, expireAt=? WHERE k=? AND leaderId=?',
      [hostport, Number(now), Number(expireAt), k, leaderId],
    );
    return r.changes > 0;
  }

  async function takeoverLeader(k, leaderId, hostport, now, expireAt) {
    const r = await driver.run(
      'UPDATE t_sched_leader SET leaderId=?, hostport=?, epoch=epoch+1, since=?, lastHeartbeat=?, expireAt=? WHERE k=? AND expireAt<=?',
      [leaderId, hostport, Number(now), Number(now), Number(expireAt), k, Number(now)],
    );
    if (r.changes > 0) return true;
    const existing = await getLeader(k);
    if (existing) return false;
    try {
      await driver.run(
        'INSERT INTO t_sched_leader (k,leaderId,hostport,epoch,since,lastHeartbeat,expireAt) VALUES (?,?,?,1,?,?,?)',
        [k, leaderId, hostport, Number(now), Number(now), Number(expireAt)],
      );
      return true;
    } catch (e) {
      if (driver.isDuplicate(e)) return false;
      throw e;
    }
  }

  // 启动时把上次进程遗留的「运行中」作业全部退回「待运行」，重新入队由 worker 领取执行。
  async function requeueRunning({ topic, now = Date.now() } = {}) {
    const r = await driver.run(
      'UPDATE t_sched_job SET status=0, activeKey=uniqueKey, workIP=NULL, startTime=NULL, lastUpdateTime=? WHERE topic=? AND status=3',
      [Number(now), topic],
    );
    return r.changes;
  }

  async function getKv(k) {
    const rows = await driver.query('SELECT v FROM t_pipeline_kv WHERE k=?', [String(k)]);
    return rows[0] ? rows[0].v : null;
  }

  async function setKv(k, v) {
    const at = Date.now();
    if (driver.dialect === 'mysql') {
      await driver.run('INSERT INTO t_pipeline_kv (k,v,updatedAt) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v), updatedAt=VALUES(updatedAt)', [String(k), String(v ?? ''), at]);
    } else {
      await driver.run('INSERT INTO t_pipeline_kv (k,v,updatedAt) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updatedAt=excluded.updatedAt', [String(k), String(v ?? ''), at]);
    }
  }

  async function listKv(prefix = '') {
    return driver.query('SELECT k, v FROM t_pipeline_kv WHERE k LIKE ?', [`${String(prefix)}%`]);
  }

  async function getChannelConfig() {
    const rows = await driver.query("SELECT v FROM t_channel_config WHERE k='channels'", []);
    return rows[0] ? rows[0].v : null;
  }

  async function setChannelConfig(v) {
    const at = Date.now();
    if (driver.dialect === 'mysql') {
      await driver.run("INSERT INTO t_channel_config (k,v,updatedAt) VALUES ('channels',?,?) ON DUPLICATE KEY UPDATE v=VALUES(v), updatedAt=VALUES(updatedAt)", [String(v ?? ''), at]);
    } else {
      await driver.run("INSERT INTO t_channel_config (k,v,updatedAt) VALUES ('channels',?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updatedAt=excluded.updatedAt", [String(v ?? ''), at]);
    }
  }

  async function getConfig(k) {
    const rows = await driver.query('SELECT v FROM t_sched_config WHERE k=?', [k]);
    return rows[0] ? rows[0].v : null;
  }

  async function setConfig(k, v) {
    if (driver.dialect === 'mysql') {
      await driver.run('INSERT INTO t_sched_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [k, v]);
    } else {
      await driver.run('INSERT INTO t_sched_config (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', [k, v]);
    }
  }

  async function getLatestPrompt(taskId) {
    const rows = await driver.query('SELECT * FROM t_sched_prompt WHERE taskId=? ORDER BY id DESC LIMIT 1', [taskId]);
    return rows[0] || null;
  }

  async function listPrompts(taskId, limit = 50) {
    return driver.query('SELECT * FROM t_sched_prompt WHERE taskId=? ORDER BY id DESC LIMIT ?', [taskId, Math.max(1, Math.min(500, Number(limit) || 50))]);
  }

  async function insertPrompt({ taskId, prompt, hash, createIP, employeeId, createdAt }) {
    try {
      const r = await driver.run(
        'INSERT INTO t_sched_prompt (taskId,prompt,hash,createIP,employeeId,createdAt) VALUES (?,?,?,?,?,?)',
        [taskId, prompt, hash, createIP || '', employeeId || '', createdAt],
      );
      return { id: r.insertId };
    } catch (e) {
      if (driver.isDuplicate(e)) return { duplicate: true };
      throw e;
    }
  }

  async function getPromptByHash(taskId, hash) {
    const rows = await driver.query('SELECT * FROM t_sched_prompt WHERE taskId=? AND hash=? ORDER BY id DESC LIMIT 1', [taskId, hash]);
    return rows[0] || null;
  }

  async function deleteTaskPrompts(taskId) {
    const r = await driver.run('DELETE FROM t_sched_prompt WHERE taskId=?', [taskId]);
    return r.changes;
  }

  function effectiveStart(row) {
    const s = Number(row.startTime);
    if (Number.isFinite(s) && s > 0) return s;
    return Number(row.createTime) || 0;
  }

  function categoryOf(row) {
    const c = String(row.category || '');
    if (c === 'peak' || c === 'offPeak') return c;
    return classify(effectiveStart(row));
  }

  async function periodStats({ topic, from, to, type = null } = {}) {
    const where = ['topic=?', 'status IN (1,2,3)', 'COALESCE(startTime, createTime) BETWEEN ? AND ?'];
    const params = [topic, Number(from), Number(to)];
    if (type) { where.push('methodName=?'); params.push(type); }
    const rows = await driver.query(
      `SELECT methodName, category, startTime, createTime FROM t_sched_job WHERE ${where.join(' AND ')}`,
      params,
    );
    let total = 0;
    let peak = 0;
    let offPeak = 0;
    const byType = new Map();
    for (const r of rows) {
      const c = categoryOf(r);
      total += 1;
      if (c === 'peak') peak += 1; else offPeak += 1;
      const key = String(r.methodName || 'unknown');
      let t = byType.get(key);
      if (!t) { t = { type: key, total: 0, peak: 0, offPeak: 0 }; byType.set(key, t); }
      t.total += 1;
      if (c === 'peak') t.peak += 1; else t.offPeak += 1;
    }
    return {
      from: Number(from),
      to: Number(to),
      total,
      peak,
      offPeak,
      offPeakRatio: total ? offPeak / total : 0,
      byType: [...byType.values()].sort((a, b) => b.total - a.total),
    };
  }

  async function jobStats({ topic = null, ...filters } = {}) {
    const { where, params } = buildJobWhere({ topic, ...filters });
    const rows = await driver.query(
      `SELECT status, methodName, category, startTime, createTime FROM t_sched_job ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`,
      params,
    );
    const byStatus = new Map();
    const byType = new Map();
    const byPeriod = { peak: 0, offPeak: 0 };
    const daily = new Map();
    for (const r of rows) {
      const st = Number(r.status);
      byStatus.set(st, (byStatus.get(st) || 0) + 1);
      const c = categoryOf(r);
      byPeriod[c] += 1;
      const type = String(r.methodName || 'unknown');
      let t = byType.get(type);
      if (!t) { t = { type, total: 0, peak: 0, offPeak: 0, success: 0, failed: 0 }; byType.set(type, t); }
      t.total += 1;
      t[c] += 1;
      if (st === 1) t.success += 1;
      if (st === 2) t.failed += 1;
      const d = new Date(effectiveStart(r));
      const p = (n) => String(n).padStart(2, '0');
      const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      let day = daily.get(key);
      if (!day) { day = { date: key, total: 0, success: 0, failed: 0, other: 0, peak: 0, offPeak: 0 }; daily.set(key, day); }
      day.total += 1;
      if (st === 1) day.success += 1; else if (st === 2) day.failed += 1; else day.other += 1;
      day[c] += 1;
    }
    return {
      total: rows.length,
      byStatus: [...byStatus.entries()].map(([status, count]) => ({ status, count })).sort((a, b) => a.status - b.status),
      byType: [...byType.values()].sort((a, b) => b.total - a.total),
      byPeriod,
      daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  async function reclassify({ topic } = {}) {
    const rows = await driver.query(
      'SELECT jobId, startTime, createTime FROM t_sched_job WHERE topic=? AND status IN (1,2,3)',
      [topic],
    );
    let updated = 0;
    for (const r of rows) {
      await driver.run('UPDATE t_sched_job SET category=? WHERE jobId=?', [classify(effectiveStart(r)), r.jobId]);
      updated += 1;
    }
    return updated;
  }

  async function backfillCategories({ topic } = {}) {
    const rows = await driver.query(
      "SELECT jobId, startTime, createTime FROM t_sched_job WHERE topic=? AND status IN (1,2,3) AND (category IS NULL OR category='')",
      [topic],
    );
    let updated = 0;
    for (const r of rows) {
      await driver.run('UPDATE t_sched_job SET category=? WHERE jobId=?', [classify(effectiveStart(r)), r.jobId]);
      updated += 1;
    }
    return updated;
  }

  return {
    insertJob, updateJob, getJob, deleteJob, listJobs, claim, claimUrgent, summary, partitionStats,
    periodStats, jobStats, reclassify, backfillCategories,
    deleteFinished, deleteExpired, deleteExpiredByCleanTime, listExpiredRows, listExpiredByCleanTimeRows, purgeTaskJobs, rehash, upsertWorker, listWorkers, setWorkerPartitions,
    countFinished,
    markStaleWorkers, listStaleWorkers, deleteWorker, deleteOfflineWorkers, requeueRunningByWorker, getLeader, renewLeader, takeoverLeader,
    requeueRunning, getKv, setKv, listKv, getChannelConfig, setChannelConfig, getConfig, setConfig,
    getLatestPrompt, listPrompts, insertPrompt, getPromptByHash, deleteTaskPrompts, driver,
  };
}
