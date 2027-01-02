export const JOB_COLUMNS = [
  'jobId', 'parentJobId', 'topic', 'groupName', 'taskId', 'partitionId', 'uniqueKey', 'activeKey',
  'classname', 'methodName', 'paramStr', 'result', 'status', 'weight', 'runtime',
  'maxRunMilliSecond', 'createIP', 'workIP', 'traceId', 'createTime', 'lastUpdateTime',
  'createMachineId', 'onlyLocal', 'startTime', 'category', 'cleanTime', 'retentionMs', 'maxRunPerServer',
];

export const WORK_COLUMNS = [
  'id', 'hostport', 'status', 'lastUpdateTime', 'partitionIds', 'role', 'version', 'topic',
];

const MYSQL = [
  `CREATE TABLE IF NOT EXISTS t_sched_job (
    jobId VARCHAR(64) NOT NULL PRIMARY KEY,
    parentJobId VARCHAR(64) NULL,
    topic VARCHAR(64) NOT NULL,
    groupName VARCHAR(128) NULL,
    taskId VARCHAR(64) NULL,
    partitionId SMALLINT NOT NULL,
    uniqueKey VARCHAR(191) NULL,
    activeKey VARCHAR(191) NULL,
    classname VARCHAR(128) NOT NULL,
    methodName VARCHAR(64) NOT NULL,
    paramStr LONGTEXT NULL,
    result LONGTEXT NULL,
    status TINYINT NOT NULL,
    weight INT NOT NULL DEFAULT 300,
    runtime BIGINT NULL,
    maxRunMilliSecond INT NOT NULL,
    createIP VARCHAR(64) NULL,
    workIP VARCHAR(64) NULL,
    traceId VARCHAR(64) NULL,
    createTime BIGINT NOT NULL,
    lastUpdateTime BIGINT NOT NULL,
    createMachineId VARCHAR(64) NULL,
    onlyLocal TINYINT NOT NULL DEFAULT 0,
    startTime BIGINT NULL,
    category VARCHAR(16) NULL,
    cleanTime BIGINT NULL,
    retentionMs BIGINT NULL,
    maxRunPerServer INT NULL,
    KEY idx_claim (topic, status, partitionId, weight, createTime),
    KEY idx_clean (topic, status, cleanTime),
    KEY idx_task (topic, groupName, createTime),
    KEY idx_task_id (topic, taskId),
    KEY idx_category (topic, category, startTime),
    UNIQUE KEY uk_active (activeKey)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS t_work_status (
    id VARCHAR(128) NOT NULL PRIMARY KEY,
    hostport VARCHAR(128) NOT NULL,
    status TINYINT NOT NULL,
    lastUpdateTime BIGINT NOT NULL,
    partitionIds TEXT NULL,
    role VARCHAR(16) NOT NULL,
    version VARCHAR(32) NULL,
    topic VARCHAR(64) NOT NULL,
    KEY idx_topic_status (topic, status, lastUpdateTime)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS t_sched_config (
    k VARCHAR(64) NOT NULL PRIMARY KEY,
    v TEXT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS t_sched_prompt (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    taskId VARCHAR(64) NOT NULL,
    prompt LONGTEXT NOT NULL,
    hash VARCHAR(64) NOT NULL,
    createIP VARCHAR(64) NULL,
    employeeId VARCHAR(64) NULL,
    createdAt BIGINT NOT NULL,
    UNIQUE KEY uk_prompt_task_hash (taskId, hash),
    KEY idx_prompt_task (taskId, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS t_sched_leader (
    k VARCHAR(64) NOT NULL PRIMARY KEY,
    leaderId VARCHAR(128) NULL,
    hostport VARCHAR(128) NULL,
    epoch BIGINT NOT NULL DEFAULT 0,
    since BIGINT NULL,
    lastHeartbeat BIGINT NULL,
    expireAt BIGINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS t_pipeline_kv (
    k VARCHAR(191) NOT NULL PRIMARY KEY,
    v LONGTEXT NULL,
    updatedAt BIGINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS t_channel_config (
    k VARCHAR(64) NOT NULL PRIMARY KEY,
    v LONGTEXT NULL,
    updatedAt BIGINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

const SQLITE = [
  `CREATE TABLE IF NOT EXISTS t_sched_job (
    jobId TEXT PRIMARY KEY, parentJobId TEXT, topic TEXT NOT NULL, groupName TEXT, taskId TEXT,
    partitionId INTEGER NOT NULL, uniqueKey TEXT, activeKey TEXT,
    classname TEXT NOT NULL, methodName TEXT NOT NULL, paramStr TEXT, result TEXT,
    status INTEGER NOT NULL, weight INTEGER NOT NULL DEFAULT 300, runtime INTEGER,
    maxRunMilliSecond INTEGER NOT NULL, createIP TEXT, workIP TEXT, traceId TEXT,
    createTime INTEGER NOT NULL, lastUpdateTime INTEGER NOT NULL,
    createMachineId TEXT, onlyLocal INTEGER NOT NULL DEFAULT 0,
    startTime INTEGER, category TEXT, cleanTime INTEGER, retentionMs INTEGER, maxRunPerServer INTEGER
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS uk_active ON t_sched_job(activeKey)',
  'CREATE INDEX IF NOT EXISTS idx_claim ON t_sched_job(topic, status, partitionId, weight, createTime)',
  'CREATE INDEX IF NOT EXISTS idx_task ON t_sched_job(topic, groupName, createTime)',
  'CREATE INDEX IF NOT EXISTS idx_task_id ON t_sched_job(topic, taskId)',
  `CREATE TABLE IF NOT EXISTS t_work_status (
    id TEXT PRIMARY KEY, hostport TEXT NOT NULL, status INTEGER NOT NULL,
    lastUpdateTime INTEGER NOT NULL, partitionIds TEXT, role TEXT NOT NULL,
    version TEXT, topic TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_topic_status ON t_work_status(topic, status, lastUpdateTime)',
  `CREATE TABLE IF NOT EXISTS t_sched_config (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS t_sched_prompt (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    taskId TEXT NOT NULL,
    prompt TEXT NOT NULL,
    hash TEXT NOT NULL,
    createIP TEXT,
    employeeId TEXT,
    createdAt INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_prompt_task ON t_sched_prompt(taskId, id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uk_prompt_task_hash ON t_sched_prompt(taskId, hash)',
  `CREATE TABLE IF NOT EXISTS t_sched_leader (
    k TEXT NOT NULL PRIMARY KEY,
    leaderId TEXT,
    hostport TEXT,
    epoch INTEGER NOT NULL DEFAULT 0,
    since INTEGER,
    lastHeartbeat INTEGER,
    expireAt INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS t_pipeline_kv (
    k TEXT NOT NULL PRIMARY KEY,
    v TEXT,
    updatedAt INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS t_channel_config (
    k TEXT NOT NULL PRIMARY KEY,
    v TEXT,
    updatedAt INTEGER NOT NULL DEFAULT 0
  )`,
];

export function ddl(dialect) { return dialect === 'mysql' ? MYSQL : SQLITE; }

async function jobColumnNames(driver, dialect) {
  if (dialect === 'mysql') {
    const rows = await driver.query(
      "SELECT COLUMN_NAME AS name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='t_sched_job'",
    );
    return new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  }
  const rows = await driver.query('PRAGMA table_info(t_sched_job)');
  return new Set(rows.map((r) => String(r.name || '').toLowerCase()));
}

// 旧库补列 + 补索引（幂等）。新库由上面的 DDL 直接建好，这里探测后跳过。
async function migrateJobColumns(driver, dialect) {
  const cols = await jobColumnNames(driver, dialect);
  if (!cols.has('starttime')) {
    await driver.exec(`ALTER TABLE t_sched_job ADD COLUMN startTime ${dialect === 'mysql' ? 'BIGINT NULL' : 'INTEGER NULL'}`);
  }
  if (!cols.has('category')) {
    await driver.exec(`ALTER TABLE t_sched_job ADD COLUMN category ${dialect === 'mysql' ? 'VARCHAR(16) NULL' : 'TEXT NULL'}`);
  }
  if (!cols.has('cleantime')) {
    await driver.exec(`ALTER TABLE t_sched_job ADD COLUMN cleanTime ${dialect === 'mysql' ? 'BIGINT NULL' : 'INTEGER NULL'}`);
  }
  if (!cols.has('retentionms')) {
    await driver.exec(`ALTER TABLE t_sched_job ADD COLUMN retentionMs ${dialect === 'mysql' ? 'BIGINT NULL' : 'INTEGER NULL'}`);
  }
  if (!cols.has('maxrunperserver')) {
    await driver.exec(`ALTER TABLE t_sched_job ADD COLUMN maxRunPerServer ${dialect === 'mysql' ? 'INT NULL' : 'INTEGER NULL'}`);
  }
  try {
    if (dialect === 'mysql') {
      const idx = await driver.query(
        "SELECT INDEX_NAME AS name FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='t_sched_job'",
      );
      if (!idx.some((r) => String(r.name || '').toLowerCase() === 'idx_category')) {
        await driver.exec('CREATE INDEX idx_category ON t_sched_job (topic, category, startTime)');
      }
      if (!idx.some((r) => String(r.name || '').toLowerCase() === 'idx_clean')) {
        await driver.exec('CREATE INDEX idx_clean ON t_sched_job (topic, status, cleanTime)');
      }
    } else {
      await driver.exec('CREATE INDEX IF NOT EXISTS idx_category ON t_sched_job(topic, category, startTime)');
      await driver.exec('CREATE INDEX IF NOT EXISTS idx_clean ON t_sched_job(topic, status, cleanTime)');
    }
  } catch { /* 索引尽力而为，失败不影响主流程 */ }
}

export async function ensureSchema(driver, dialect) {
  for (const sql of ddl(dialect)) await driver.exec(sql);
  await migrateJobColumns(driver, dialect);
}
