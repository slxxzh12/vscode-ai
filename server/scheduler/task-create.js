import path from 'node:path';
import { createAiWorkflow, pruneAiWorkflows } from './ai-workflow.js';
import { writeWorkflowDirHintFile } from '../workflow-guard.js';

export async function createTaskFromInput({ store, engine, queue, input, meta = {} }) {
  const taskInput = { ...(input || {}) };
  const workDir = String(taskInput.runCwd || taskInput.cwd || '').trim();
  const language = String(taskInput.language || '').trim();
  if (taskInput.once === true && taskInput.type === 'ai'
    && taskInput.ai && taskInput.ai.source === 'prompt'
    && typeof taskInput.ai.prompt === 'string' && taskInput.ai.prompt.trim()) {
    try {
      const dataDir = path.dirname(store.dir);
      const wf = createAiWorkflow({ dataDir, prompt: taskInput.ai.prompt, workDir, language });
      if (wf.dir) taskInput.ai = { ...taskInput.ai, workflowDir: wf.dir };
      pruneAiWorkflows({ dataDir });
    } catch { /* 生成失败则退回内联提示词 */ }
  }
  if (taskInput.ai && taskInput.ai.workflowDir) {
    writeWorkflowDirHintFile(taskInput.ai.workflowDir, workDir, language);
  }
  const r = store.createTask(taskInput, meta);
  if (r.error) return { error: r.error, status: 400 };
  const task = r.task;
  if (task && task.type === 'ai' && task.ai?.source === 'prompt') {
    const prompt = store.promptTextOf ? store.promptTextOf(task) : String(task.ai.prompt || '');
    try { await queue.recordPrompt(task.id, prompt, meta); } catch { /* 提示词历史写入失败不阻断任务保存 */ }
  }
  engine.reschedule(task);
  engine.notifyTasksChanged();
  return { task };
}
