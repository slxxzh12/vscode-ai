-- 分布式任务队列选主表（MySQL / SQLite 通用语义，实际 DDL 在 server/scheduler/queue/schema.js 按方言生成）
CREATE TABLE IF NOT EXISTS t_sched_leader (
  k VARCHAR(64) NOT NULL PRIMARY KEY,
  leaderId VARCHAR(128) NULL,
  hostport VARCHAR(128) NULL,
  epoch BIGINT NOT NULL DEFAULT 0,
  since BIGINT NULL,
  lastHeartbeat BIGINT NULL,
  expireAt BIGINT NOT NULL DEFAULT 0
);

-- 初始化（任务队列页「初始化数据表」/ POST /api/scheduler/queue/config/init）会在目标 MySQL 库执行
-- CREATE DATABASE IF NOT EXISTS <database> CHARACTER SET utf8mb4 后，按 server/scheduler/queue/schema.js 幂等创建：
-- t_sched_job、t_work_status、t_sched_config、t_sched_prompt、t_sched_leader（SQLite 本地库同样建这五张表）。

-- 说明：t_work_status 结构不变（已有 id/hostport/status/lastUpdateTime/partitionIds/role/version/topic）。
-- 行为变化：离线机器由 Leader 直接 DELETE（不再置 status=0），其 RUNNING 作业退回队列。
-- 清理示例（由 Leader 执行）：
--   UPDATE t_sched_job SET status=0, workIP=NULL, startTime=NULL, activeKey=uniqueKey, lastUpdateTime=?
--   WHERE topic=? AND status=3 AND workIP=?;
--   DELETE FROM t_work_status WHERE topic=? AND id=?;
