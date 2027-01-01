import path from 'node:path';
import { classifyPeriod } from '@devflow/shared/peak-window';
import { createQueueConfig } from './config.js';
import { createSqliteDriver } from './driver-sqlite.js';
import { createMysqlDriver } from './driver-mysql.js';
import { createRepository } from './repository.js';
import { createQueueService } from './service.js';
import { tempRootForSchedulerDir } from '../temp-dir.js';

export async function initializeQueue({ dir, dbFile = null, input = {}, logger = console }) {
  const cfg = createQueueConfig({ dir, logger });
  const backend = input.backend === 'mysql' ? 'mysql' : input.backend === 'sqlite' ? 'sqlite' : cfg.get().backend;
  if (backend === 'sqlite') {
    const driver = await createSqliteDriver({ file: dbFile || path.join(dir, '..', 'void.db') });
    await driver.close();
    return { ok: true, backend: 'sqlite', tables: ['t_sched_job', 't_work_status', 't_sched_config', 't_sched_prompt', 't_sched_leader'] };
  }
  const conn = cfg.mysqlConnection(input || {});
  if (!conn) return { error: 'host/database required' };
  if (!/^[A-Za-z0-9_$-]+$/.test(conn.database)) return { error: 'bad-database' };
  if (!Number.isInteger(conn.port) || conn.port < 1 || conn.port > 65535) return { error: 'bad-port' };
  const mysql = await import('mysql2/promise');
  const admin = await mysql.createConnection({
    host: conn.host, port: conn.port, user: conn.user, password: conn.password, charset: 'utf8mb4',
  });
  try {
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${conn.database}\` CHARACTER SET utf8mb4`);
  } finally {
    await admin.end();
  }
  const driver = await createMysqlDriver({
    host: conn.host, port: conn.port, user: conn.user, password: conn.password, database: conn.database, logger,
  });
  await driver.close();
  return { ok: true, backend: 'mysql', tables: ['t_sched_job', 't_work_status', 't_sched_config', 't_sched_prompt', 't_sched_leader'] };
}

export function createQueue({ dir, dbFile = null, logger = console, now = () => Date.now(), classify = (ts) => classifyPeriod(ts) }) {
  const config = createQueueConfig({ dir, logger });
  let service = null;
  let driver = null;

  async function init() {
    if (service) return service;
    const c = config.get();
    if (c.backend === 'mysql') {
      driver = await createMysqlDriver({
        host: c.mysql.host, port: c.mysql.port, user: c.mysql.user,
        password: config.openPassword(), database: c.mysql.database, logger,
      });
    } else {
      driver = await createSqliteDriver({ file: dbFile || path.join(dir, '..', 'void.db') });
    }
    const repo = createRepository(driver, { classify });
    service = createQueueService({ repo, now, logger, classify, tempRoot: tempRootForSchedulerDir(dir) });
    return service;
  }

  const proxy = {
    ready: init,
    config,
    topic: 'scheduler.jobs',
    get driver() { return driver; },
    get repo() { return service?.repo || null; },
  };
  for (const name of ['partitionCount', 'enqueueTask', 'enqueueExternalJob', 'updateExternalJob', 'approve', 'reject', 'cancel', 'claim', 'claimUrgent', 'complete', 'retry', 'runNow',
    'cleanupFinished', 'deleteExpired', 'cleanupExpired', 'cleanupByCleanTime', 'countFinished', 'getRetentionDays', 'setRetentionDays', 'setJobPriority',
    'getRecordRetentionDays', 'setRecordRetentionDays', 'getOnceRetentionDays', 'setOnceRetentionDays',
    'deleteTaskJobs', 'purgeTaskJobs', 'discardQueuedJob', 'failRunningByWorker', 'recoverRunning', 'requeueRunning', 'requeueRunningByWorker', 'setPartitionCount', 'rehash', 'applyCallback',
    'getJob', 'listJobs', 'summary', 'partitionStats', 'parseParam',
    'periodStats', 'jobStats', 'reclassify', 'backfillCategories',
    'recordPrompt', 'getLatestPrompt', 'getPromptByHash', 'listPrompts', 'deleteTaskPrompts', 'getKv', 'setKv', 'listKv', 'getChannelConfig', 'setChannelConfig']) {
    proxy[name] = async (...args) => (await init())[name](...args);
  }
  proxy.initialize = async (input) => initializeQueue({ dir, dbFile, input, logger });
  proxy.close = async () => { if (driver) await driver.close(); service = null; driver = null; };
  return proxy;
}
