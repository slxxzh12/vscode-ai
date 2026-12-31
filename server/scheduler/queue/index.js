import path from 'node:path';
import { classifyPeriod } from '@devflow/shared/peak-window';
import { createQueueConfig } from './config.js';
import { createSqliteDriver } from './driver-sqlite.js';
import { createMysqlDriver } from './driver-mysql.js';
import { createRepository } from './repository.js';
import { createQueueService } from './service.js';
import { tempRootForSchedulerDir } from '../temp-dir.js';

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
    'deleteTaskJobs', 'purgeTaskJobs', 'discardQueuedJob', 'failRunningByWorker', 'recoverRunning', 'requeueRunning', 'setPartitionCount', 'rehash', 'applyCallback',
    'getJob', 'listJobs', 'summary', 'partitionStats', 'parseParam',
    'periodStats', 'jobStats', 'reclassify', 'backfillCategories',
    'recordPrompt', 'getLatestPrompt', 'getPromptByHash', 'listPrompts', 'deleteTaskPrompts']) {
    proxy[name] = async (...args) => (await init())[name](...args);
  }
  proxy.close = async () => { if (driver) await driver.close(); service = null; driver = null; };
  return proxy;
}
