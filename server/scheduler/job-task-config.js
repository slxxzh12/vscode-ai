function strField(body, key) {
  if (!body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, key)) return undefined;
  return String(body[key] ?? '').trim();
}

export function pickTaskConfigPatch(body) {
  const patch = {};
  const workflowPath = strField(body, 'workflowPath');
  const cwd = strField(body, 'cwd');
  const agentId = strField(body, 'agentId');
  if (workflowPath !== undefined) patch.workflowPath = workflowPath;
  if (cwd !== undefined) patch.cwd = cwd;
  if (agentId !== undefined) patch.agentId = agentId;
  return patch;
}

export function applySnapshotTaskConfig(snapshot, patch = {}) {
  const base = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const prevTask = base.task && typeof base.task === 'object' ? base.task : {};
  const task = { ...prevTask };
  if (patch.workflowPath !== undefined) {
    const value = patch.workflowPath;
    if (prevTask.ai && typeof prevTask.ai === 'object') {
      const ai = { ...prevTask.ai };
      if (value) ai.workflowDir = value; else delete ai.workflowDir;
      task.ai = ai;
    }
    if (prevTask.codegen && typeof prevTask.codegen === 'object') {
      const codegen = { ...prevTask.codegen };
      if (value) codegen.subtaskDir = value; else delete codegen.subtaskDir;
      task.codegen = codegen;
    }
    if (value) {
      task.workflowDir = value;
      task.workflowPath = value;
    } else {
      delete task.workflowDir;
      delete task.workflowPath;
    }
  }
  if (patch.cwd !== undefined) {
    if (patch.cwd) task.runCwd = patch.cwd; else delete task.runCwd;
  }
  if (patch.agentId !== undefined) {
    if (patch.agentId) task.agentId = patch.agentId; else delete task.agentId;
  }
  return { ...base, task };
}

export function buildTaskDefinitionPatch(task, patch = {}) {
  const out = {};
  const prev = task && typeof task === 'object' ? task : {};
  if (patch.workflowPath !== undefined) {
    const value = patch.workflowPath;
    out.workflowDir = value || null;
    if (prev.ai && typeof prev.ai === 'object') {
      const ai = { ...prev.ai };
      if (value) ai.workflowDir = value; else delete ai.workflowDir;
      out.ai = ai;
    }
    if (prev.codegen && typeof prev.codegen === 'object') {
      const codegen = { ...prev.codegen };
      if (value) codegen.subtaskDir = value; else delete codegen.subtaskDir;
      out.codegen = codegen;
    }
  }
  if (patch.cwd !== undefined) out.runCwd = patch.cwd || null;
  if (patch.agentId !== undefined) out.agentId = patch.agentId || null;
  return out;
}
