// 周期任务执行时由引擎派生一次性子任务（oneOffTaskId），作业的 taskId 是子任务 id。
// 查询某任务的执行记录时必须把子任务 id 一并纳入，否则历史里只剩变更前挂在父任务下的旧记录。
export function jobTaskIdsOf(taskOrId) {
  if (typeof taskOrId === 'string') return taskOrId ? [taskOrId] : [];
  const ids = new Set();
  const task = taskOrId && typeof taskOrId === 'object' ? taskOrId : {};
  if (task.id) ids.add(String(task.id));
  if (Array.isArray(task.oneOffTaskIds)) {
    for (const id of task.oneOffTaskIds) if (id) ids.add(String(id));
  }
  if (task.lastOneOffTaskId) ids.add(String(task.lastOneOffTaskId));
  return [...ids];
}
