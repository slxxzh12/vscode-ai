import fs from 'node:fs';
import path from 'node:path';

export function safeTaskFolder(v, fallback = 'task') {
  const s = String(v || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|\.+$/g, '').trim();
  return s || fallback;
}

// 共享临时目录：与端口数据目录同级（<数据目录>/temp/<任务Id>）。
export function tempRootForSchedulerDir(schedulerDir) {
  return schedulerDir ? path.join(path.dirname(String(schedulerDir)), 'temp') : '';
}

export function tempRootForWorkflowsTimerDir(timerDir) {
  return timerDir ? path.join(path.dirname(String(timerDir)), 'temp') : '';
}

export function removeTaskTempInRoot({ tempRoot, taskId } = {}) {
  const id = safeTaskFolder(taskId, '');
  if (!tempRoot || !id) return false;
  const dir = path.join(String(tempRoot), id);
  try {
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch { return false; }
}

export function removeTaskTempFromJob({ job, tempRoot } = {}) {
  if (!job || !tempRoot) return false;
  let snap = job;
  if (typeof snap === 'string') {
    try { snap = JSON.parse(snap); } catch { snap = null; }
  }
  if (snap && snap.paramStr) {
    try { snap = JSON.parse(snap.paramStr); } catch { snap = null; }
  }
  const task = snap && snap.task ? snap.task : null;
  const taskId = (task && task.id) || job.taskId || '';
  return removeTaskTempInRoot({ tempRoot, taskId });
}
