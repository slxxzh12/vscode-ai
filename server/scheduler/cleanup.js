import fsp from 'node:fs/promises';
import path from 'node:path';
import { removeTaskTempInRoot, tempRootForSchedulerDir } from './temp-dir.js';

const BATCH = 50;

async function readdirSafe(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function statSafe(p) {
  try {
    return await fsp.lstat(p);
  } catch {
    return null;
  }
}

async function jsonTime(file) {
  try {
    const j = JSON.parse(await fsp.readFile(file, 'utf8'));
    const t = Number(j.createdAt ?? j.startedAt);
    return Number.isFinite(t) && t > 0 ? t : 0;
  } catch {
    return 0;
  }
}

async function removeEmptyDir(dir) {
  try {
    const list = await fsp.readdir(dir);
    if (list.length === 0) await fsp.rmdir(dir);
  } catch {
    /* ignore */
  }
}

// 记录/报告清理：只遍历 `<dir>/{tasks,logs,reports}` 已知子目录，按 mtime/createdAt 删除过期条目。
// 异步分批让出事件循环，避免阻塞服务。返回删除计数与失败数。
export async function cleanupRecords({ dir, before } = {}) {
  const out = { tasks: 0, logs: 0, reports: 0, failed: 0 };
  const cutoff = Number(before);
  if (!dir || !Number.isFinite(cutoff)) return out;
  const base = path.resolve(String(dir));
  let work = 0;
  const tick = async () => {
    work += 1;
    if (work % BATCH === 0) await new Promise((r) => setImmediate(r));
  };

  // tasks/<taskId>/<runId>/
  const tasksRoot = path.join(base, 'tasks');
  for (const taskEnt of await readdirSafe(tasksRoot)) {
    if (!taskEnt.isDirectory() || taskEnt.isSymbolicLink()) continue;
    const taskDir = path.join(tasksRoot, taskEnt.name);
    let removedRuns = 0;
    for (const runEnt of await readdirSafe(taskDir)) {
      if (!runEnt.isDirectory() || runEnt.isSymbolicLink()) continue;
      const runDir = path.join(taskDir, runEnt.name);
      const st = await statSafe(runDir);
      if (!st || !st.isDirectory()) continue;
      let age = st.mtimeMs;
      const created = await jsonTime(path.join(runDir, 'run.json'));
      if (created > 0) age = created;
      if (age && age < cutoff) {
        try {
          await fsp.rm(runDir, { recursive: true, force: true });
          out.tasks += 1;
          removedRuns += 1;
        } catch {
          out.failed += 1;
        }
      }
      await tick();
    }
    await removeEmptyDir(taskDir);
    if (removedRuns > 0) {
      try { removeTaskTempInRoot({ tempRoot: tempRootForSchedulerDir(base), taskId: taskEnt.name }); } catch { /* ignore */ }
    }
  }

  // logs/<taskId>/<runId>.log
  const logsRoot = path.join(base, 'logs');
  for (const taskEnt of await readdirSafe(logsRoot)) {
    if (!taskEnt.isDirectory() || taskEnt.isSymbolicLink()) continue;
    const taskDir = path.join(logsRoot, taskEnt.name);
    for (const fileEnt of await readdirSafe(taskDir)) {
      if (!fileEnt.isFile() || fileEnt.isSymbolicLink()) continue;
      if (!fileEnt.name.endsWith('.log')) continue;
      const file = path.join(taskDir, fileEnt.name);
      const st = await statSafe(file);
      if (!st || !st.isFile()) continue;
      if (st.mtimeMs && st.mtimeMs < cutoff) {
        try {
          await fsp.rm(file, { force: true });
          out.logs += 1;
        } catch {
          out.failed += 1;
        }
      }
      await tick();
    }
    await removeEmptyDir(taskDir);
  }

  // reports/<uniqueKey>/（meta.createdAt 优先，其次 report.md mtime，最后目录 mtime）
  const reportsRoot = path.join(base, 'reports');
  for (const ent of await readdirSafe(reportsRoot)) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const repDir = path.join(reportsRoot, ent.name);
    const st = await statSafe(repDir);
    if (!st || !st.isDirectory()) continue;
    let age = await jsonTime(path.join(repDir, 'meta.json'));
    if (!age) {
      const md = await statSafe(path.join(repDir, 'report.md'));
      age = md && md.isFile() ? md.mtimeMs : st.mtimeMs;
    }
    if (age && age < cutoff) {
      try {
        await fsp.rm(repDir, { recursive: true, force: true });
        out.reports += 1;
      } catch {
        out.failed += 1;
      }
    }
    await tick();
  }

  return out;
}
