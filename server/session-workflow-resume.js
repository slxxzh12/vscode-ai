import path from 'node:path';
import { expandAllSteps } from '@devflow/shared/workflow-group';
import { WORKFLOW_HINT_FILE } from './workflow-guard.js';

// 与 run-workflow-steps 保持一致：000_系统提示词 会合并进紧随其后的首个真实步骤，不算单独一步。
const isHintStepId = (id) => String(id || '').replace(/#\d+$/, '').split('/').pop() === WORKFLOW_HINT_FILE;

// 按工作流 id / 路径 basename / 名称从候选定义里找会话挂钩的工作流。
export function findWorkflowForResume(workflows, { workflowId = '', workflowName = '', workflowPath = '' } = {}) {
  const list = Array.isArray(workflows) ? workflows : [];
  const wid = String(workflowId || '').trim();
  const wname = String(workflowName || '').trim();
  const base = workflowPath ? path.basename(String(workflowPath).replace(/[\\/]+$/, '')) : '';
  const strip = (s) => String(s || '').replace(/^\d+_/, '');
  return (wid && list.find((w) => String(w.id) === wid))
    || (base && list.find((w) => String(w.id) === base || String(w.label || '') === strip(base)))
    || (wname && list.find((w) => String(w.id) === wname || String(w.label || '') === wname || strip(w.id) === wname))
    || null;
}

// 根据持久化的运行快照或任务运行状态，算出要跳过的已完成步骤与续跑起始位置。
export function buildWorkflowResumePlan({ workflow, snapshot = null, runState = null } = {}) {
  const steps = expandAllSteps(workflow?.stages || []);
  if (!workflow || !steps.length) return null;
  if (snapshot && Array.isArray(snapshot.steps) && snapshot.steps.length) {
    const snapWf = String(snapshot.workflowId || '').trim();
    const matches = !snapWf
      || snapWf === String(workflow.id)
      || String(snapshot.workflowName || '') === String(workflow.label || '');
    if (!matches) {
      // 快照属于别的工作流：忽略它，继续按任务运行状态判断
    } else {
      const status = String(snapshot.status || '');
      if (status === 'done' || status === 'aborted') return null;
      const byId = new Map(steps.map((s) => [s.id, s]));
      const stepIds = snapshot.steps.map((s) => String((s && s.id) || '')).filter((id) => byId.has(id));
      if (!stepIds.length) return null;
      const done = new Set(
        snapshot.steps
          .filter((s) => String((s && s.status) || '') === 'done')
          .map((s) => String(s.id)),
      );
      const startIndex = stepIds.findIndex((id) => !done.has(id));
      if (startIndex < 0) return null;
      return {
        workflowId: workflow.id,
        workflowName: workflow.label || workflow.id,
        stepIds,
        doneIds: [...done].filter((id) => byId.has(id)),
        startIndex,
      };
    }
  }
  if (runState && typeof runState === 'object') {
    const status = String(runState.status || '');
    if (status === 'done') return null;
    const realIdx = [];
    steps.forEach((s, i) => { if (!isHintStepId(s.id)) realIdx.push(i); });
    if (!realIdx.length) return null;
    const completedThrough = Number.isInteger(runState.completedThrough) ? runState.completedThrough : -1;
    let startReal = Number.isInteger(runState.failedIndex) ? runState.failedIndex : completedThrough + 1;
    if (startReal <= completedThrough) startReal = completedThrough + 1;
    if (startReal < 0) startReal = 0;
    if (startReal >= realIdx.length) return null;
    const startExpanded = realIdx[startReal];
    return {
      workflowId: workflow.id,
      workflowName: workflow.label || workflow.id,
      stepIds: null,
      doneIds: steps.slice(0, startExpanded).map((s) => s.id),
      startIndex: startExpanded,
    };
  }
  return null;
}

function workflowFilePath(hookedDir, hookedId) {
  const dir = String(hookedDir || '').trim();
  const id = String(hookedId || '').trim();
  if (!dir) return '';
  if (!id) return dir;
  const base = path.basename(dir.replace(/[\\/]+$/, ''));
  return base === id ? dir : path.join(dir, id);
}

// 恢复会话后统一入口：会话挂钩了工作流且存在未完成进度时，续跑并跳过已完成步骤。
export async function resumeSessionWorkflow({
  session, rec = null,
  workflowRunner = null,
  runStore = null,
  listWorkflows = null,
  getRunState = null,
  logger = console,
} = {}) {
  const sid = String((session && session.id) || '').trim();
  if (!sid || !workflowRunner || !session || session.kind !== 'agent') return { resumed: false, reason: 'not-applicable' };
  if (typeof workflowRunner.activeRunForSession === 'function' && workflowRunner.activeRunForSession(sid)) {
    return { resumed: false, reason: 'busy' };
  }
  const hookedDir = String(session.workflowDir || (rec && rec.workflowDir) || '').trim();
  const hookedId = String(session.workflowId || (rec && rec.workflowId) || '').trim();
  let snapshot = null;
  try { snapshot = runStore && typeof runStore.get === 'function' ? runStore.get(sid) : null; } catch { snapshot = null; }
  const workflowPath = workflowFilePath(hookedDir, hookedId);
  let runState = null;
  if (typeof getRunState === 'function') {
    try { runState = await getRunState({ sessionId: sid, workflowPath }); } catch { runState = null; }
  }
  if (!snapshot && !runState) return { resumed: false, reason: 'no-progress' };
  let workflows = [];
  if (typeof listWorkflows === 'function') {
    try { workflows = listWorkflows(sid) || []; } catch { workflows = []; }
  }
  const workflow = findWorkflowForResume(workflows, {
    workflowId: (runState && runState.workflowId) || (snapshot && snapshot.workflowId) || hookedId,
    workflowName: (snapshot && snapshot.workflowName) || '',
    workflowPath: workflowPath || hookedDir,
  });
  if (!workflow) return { resumed: false, reason: 'workflow-not-found' };
  const plan = buildWorkflowResumePlan({ workflow, snapshot, runState });
  if (!plan) return { resumed: false, reason: 'nothing-to-resume' };
  const res = workflowRunner.resumeAll({
    workflowId: workflow.id,
    sessionId: sid,
    doneIds: plan.doneIds,
    stepIds: plan.stepIds,
    startIndex: plan.startIndex,
  });
  if (!res || !res.ok) {
    return { resumed: false, reason: (res && res.code) || 'resume-failed' };
  }
  if (res.done) return { resumed: false, reason: 'nothing-to-resume' };
  try {
    logger?.info?.(`session workflow resumed: session=${sid} workflow=${workflow.id} from=${plan.startIndex}`);
  } catch { /* ignore */ }
  return { resumed: true, workflowId: workflow.id, startIndex: plan.startIndex, doneIds: plan.doneIds };
}
